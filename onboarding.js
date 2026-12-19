/**
 * DualForge AI — onboarding.js
 * Умный Куратор старта (5 шагов, можно свернуть или пропустить)
 * плюс вкладки «Ключи» и «Проекты» для повседневной работы.
 */

import {
  now, listGateways, saveGateway, saveGithubToken, upsertModel,
  listProjects, saveProject, deleteProject, getGateway, getProject
} from './db.js';
import { createAi } from './ai.js';
import { createGithub, MEMORY_FILES } from './github.js';
import { CLEAN_SEEDS } from './modals.js';

export const CURATOR_STEPS = Object.freeze([
  { id: 'gateway', index: 1, title: 'AI-шлюз', hint: 'Ключ, адрес и модель. Пинг покажет, живой ли доступ.' },
  { id: 'repo', index: 2, title: 'GitHub', hint: 'Токен и репозиторий. Пустой репозиторий — не ошибка прав.' },
  { id: 'memory', index: 3, title: 'Память', hint: 'ARCHITECTURE.md, DEVLOG.md и .ai-rules.md с чистого листа.' },
  { id: 'idea', index: 4, title: 'Идея', hint: 'Мини-интервью: что делаем, для кого и зачем.' },
  { id: 'start', index: 5, title: 'Старт', hint: 'Создаём проект в два клика и открываем чат.' }
]);

export const GATEWAY_TEMPLATES = Object.freeze({
  aitunnel: { id: 'aitunnel', label: 'AITUNNEL', baseUrl: 'https://api.aitunnel.ru/v1', model: 'gpt-4o-mini', currency: 'RUB', rubMode: true },
  polza: { id: 'polza', label: 'Polza AI', baseUrl: 'https://api.polza.ai/v1', model: 'gpt-4o-mini', currency: 'RUB', rubMode: true },
  proxyapi: { id: 'proxyapi', label: 'ProxyAPI', baseUrl: 'https://api.proxyapi.ru/openai/v1', model: 'gpt-4o-mini', currency: 'RUB', rubMode: true },
  openrouter: { id: 'openrouter', label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', model: 'openai/gpt-4o-mini', currency: 'USD', rubMode: false },
  google: { id: 'google', label: 'Google AI Studio', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-2.0-flash', currency: 'USD', rubMode: false },
  custom: { id: 'custom', label: 'Custom', baseUrl: '', model: '', currency: 'RUB', rubMode: true }
});

const esc = (value) => String(value == null ? '' : value)
  .replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));

export function blankGatewayDraft(providerId = 'aitunnel') {
  const tpl = GATEWAY_TEMPLATES[providerId] || GATEWAY_TEMPLATES.custom;
  return {
    label: tpl.label, provider: tpl.id, baseUrl: tpl.baseUrl, apiKey: '', model: tpl.model,
    owner: '', repo: '', branch: 'main', token: '', idea: '', projectName: 'DualForge AI'
  };
}

export async function probeGateway({ baseUrl, apiKey, provider = 'custom', model = '', timeoutMs = 60000 } = {}) {
  if (!baseUrl) return { ok: false, reason: 'baseUrl не задан' };
  if (!apiKey) return { ok: false, reason: 'API-ключ не задан' };
  if (!model) return { ok: false, reason: 'ID модели не задан' };
  const client = createAi({ provider, baseUrl, apiKey, model, timeoutMs });
  try {
    return await client.ping();
  } catch (error) {
    return { ok: false, reason: String((error && error.message) || error) };
  }
}

export async function probeRepoAccess({ token = '', owner = '', repo = '', branch = 'main' } = {}) {
  if (!token) return { ok: false, reason: 'token-empty', canRead: false, canWrite: false };
  if (!owner || !repo) return { ok: false, reason: 'owner-repo-empty', canRead: false, canWrite: false };
  const gh = createGithub({ token, owner, repo, branch });
  try {
    const access = await gh.checkAccess();
    return { ...access, checkedAt: now() };
  } catch (error) {
    return { ok: false, reason: String((error && error.message) || error), canRead: false, canWrite: false };
  }
}

export async function initProjectMemory(gh, options = {}) {
  if (!gh) throw new Error('initProjectMemory: нужен GitHub-клиент');
  const seeds = { ...CLEAN_SEEDS };
  if (options.idea) {
    seeds['ARCHITECTURE.md'] = '# ARCHITECTURE.md\n\n## Идея проекта\n\n' + String(options.idea).slice(0, 2000)
      + '\n\n## Дерево файлов\n\n<!-- DF:TREE:START -->\n- (пока нет файлов)\n<!-- DF:TREE:END -->\n';
  }
  const existing = await gh.getMemoryFiles().catch(() => ({ files: {}, missing: [] }));
  const entries = [];
  for (const path of MEMORY_FILES) {
    if (!existing.files || !existing.files[path]) entries.push({ path, content: seeds[path] || '' });
  }
  if (!entries.length) return { committed: false, paths: [], reason: 'memory-exists' };
  const result = await gh.commitEntries(entries, options.message || 'DualForge: инициализация памяти проекта');
  return { committed: true, paths: entries.map((entry) => entry.path), result };
}

export function createOnboarding(deps = {}) {
  const { onNotice = () => {}, onEvent = () => {} } = deps;
  const state = {
    step: 1, busy: false, collapsed: false, skipped: false,
    draft: blankGatewayDraft('aitunnel'),
    gatewayId: null, projectId: null,
    ping: null, access: null, memory: null, log: []
  };

  const snapshot = () => ({
    step: state.step, busy: state.busy, collapsed: state.collapsed, skipped: state.skipped,
    draft: { ...state.draft, apiKey: state.draft.apiKey ? '***' : '', token: state.draft.token ? '***' : '' },
    gatewayId: state.gatewayId, projectId: state.projectId,
    ping: state.ping, access: state.access, memory: state.memory, log: state.log.slice(-8)
  });

  const emit = (type, payload = {}) => {
    state.log.push({ type, at: now() });
    onEvent(type, { ...payload, state: snapshot() });
  };

  function setDraft(patch = {}) {
    state.draft = { ...state.draft, ...patch };
    if (patch.provider && GATEWAY_TEMPLATES[patch.provider]) {
      const tpl = GATEWAY_TEMPLATES[patch.provider];
      if (!patch.baseUrl && tpl.baseUrl) state.draft.baseUrl = tpl.baseUrl;
    }
    emit('onboarding:draft');
    return state.draft;
  }

  function setStep(step) {
    const next = Math.min(CURATOR_STEPS.length, Math.max(1, Number(step) || 1));
    state.step = next;
    emit('onboarding:step', { note: String(next) });
    return state.step;
  }

  const next = () => setStep(state.step + 1);
  const prev = () => setStep(state.step - 1);

  function skip() {
    state.skipped = true;
    state.collapsed = true;
    emit('onboarding:skipped');
    return snapshot();
  }

  function collapse(on = true) {
    state.collapsed = Boolean(on);
    emit('onboarding:collapsed');
    return state.collapsed;
  }

  function reset() {
    state.step = 1;
    state.skipped = false;
    state.collapsed = false;
    state.ping = null;
    state.access = null;
    state.memory = null;
    emit('onboarding:reset');
    return snapshot();
  }

  async function saveGatewayStep() {
    const d = state.draft;
    if (!d.baseUrl) throw new Error('Укажи Base URL шлюза');
    if (!d.apiKey) throw new Error('Укажи API-ключ');
    if (!d.model) throw new Error('Укажи ID модели — он главнее пресетов');
    state.busy = true;
    try {
      const saved = await saveGateway({
        id: state.gatewayId || undefined,
        label: d.label || 'Шлюз',
        provider: d.provider || 'custom',
        baseUrl: d.baseUrl,
        apiKey: d.apiKey,
        models: [{ id: d.model, enabled: true, custom: true }]
      });
      state.gatewayId = saved.id;
      if (d.model) await upsertModel(saved.id, { id: d.model, enabled: true }).catch(() => null);
      emit('onboarding:gateway-saved', { note: saved.id });
      return saved;
    } finally {
      state.busy = false;
    }
  }

  async function testGateway() {
    state.busy = true;
    try {
      const result = await probeGateway({
        baseUrl: state.draft.baseUrl, apiKey: state.draft.apiKey,
        provider: state.draft.provider, model: state.draft.model
      });
      state.ping = result;
      emit('onboarding:ping', { note: result.ok ? 'ok' : (result.reason || 'fail') });
      return result;
    } finally {
      state.busy = false;
    }
  }

  async function testRepo() {
    state.busy = true;
    try {
      const result = await probeRepoAccess({
        token: state.draft.token, owner: state.draft.owner,
        repo: state.draft.repo, branch: state.draft.branch || 'main'
      });
      state.access = result;
      if (result.ok && state.gatewayId) {
        await saveGithubToken(state.gatewayId, { label: 'GitHub', token: state.draft.token }).catch(() => null);
      }
      emit('onboarding:access', { note: String(result.reason || result.status || '') });
      return result;
    } finally {
      state.busy = false;
    }
  }

  async function initMemory() {
    if (!state.draft.token || !state.draft.owner || !state.draft.repo) throw new Error('Сначала подключи GitHub-репозиторий');
    state.busy = true;
    try {
      const gh = createGithub({
        token: state.draft.token, owner: state.draft.owner,
        repo: state.draft.repo, branch: state.draft.branch || 'main'
      });
      const result = await initProjectMemory(gh, { idea: state.draft.idea });
      state.memory = result;
      emit('onboarding:memory', { note: (result.paths || []).join(', ') });
      return result;
    } finally {
      state.busy = false;
    }
  }

  async function createProject() {
    const d = state.draft;
    if (!state.gatewayId) await saveGatewayStep();
    const project = await saveProject({
      id: state.projectId || undefined,
      name: d.projectName || 'DualForge AI',
      repoOwner: d.owner || '',
      repoName: d.repo || '',
      branch: d.branch || 'main',
      gatewayId: state.gatewayId,
      appId: 'com.dualforge.ai'
    });
    state.projectId = project.id;
    emit('onboarding:project', { note: project.id });
    return project;
  }

  async function finish() {
    const project = state.projectId ? { id: state.projectId } : await createProject();
    state.skipped = true;
    state.collapsed = true;
    emit('onboarding:done', { note: project.id });
    return { gatewayId: state.gatewayId, projectId: project.id };
  }

  return {
    state, getState: snapshot, setDraft, setStep, next, prev, skip, collapse, reset,
    saveGatewayStep, testGateway, testRepo, initMemory, createProject, finish
  };
}

export function renderOnboarding(root, onboarding, options = {}) {
  if (!root) throw new Error('renderOnboarding: нужен корневой элемент');
  const { onDone = () => {}, onNotice = () => {} } = options;

  const draw = () => {
    const s = onboarding.getState();
    const d = s.draft;
    const step = s.step;
    const stepMeta = CURATOR_STEPS[step - 1] || CURATOR_STEPS[0];

    const progress = CURATOR_STEPS.map((item) => {
      const cls = item.index === step ? 'is-active' : (item.index < step ? 'is-done' : '');
      return '<span class="curator-dot ' + cls + '" data-step="' + item.index + '">' + item.index + '</span>';
    }).join('');

    let form = '';
    if (step === 1) {
      form = '<label>Шлюз<select data-draft="provider">'
        + Object.values(GATEWAY_TEMPLATES).map((tpl) =>
          '<option value="' + esc(tpl.id) + '"' + (d.provider === tpl.id ? ' selected' : '') + '>' + esc(tpl.label) + '</option>'
        ).join('') + '</select></label>'
        + '<label>Base URL<input type="text" spellcheck="false" data-draft="baseUrl" value="' + esc(d.baseUrl) + '"></label>'
        + '<label>API-ключ<input type="password" spellcheck="false" data-draft="apiKey" value="" placeholder="' + (d.apiKey ? 'ключ сохранён' : 'sk-...') + '"></label>'
        + '<label>ID модели<input type="text" spellcheck="false" data-draft="model" value="' + esc(d.model) + '"></label>'
        + '<div class="curator-row"><button class="ghost-btn" type="button" data-act="ping">Проверить ключ (ping)</button>'
        + '<button class="ghost-btn" type="button" data-act="save-gateway">Сохранить шлюз</button></div>'
        + (s.ping ? '<div class="curator-note">' + (s.ping.ok
          ? 'Ок · ' + esc(s.ping.model) + ' · ' + esc(s.ping.latencyMs) + ' мс · ' + esc((s.ping.answer || s.ping.reasoning || '').slice(0, 160))
          : 'Ошибка: ' + esc(s.ping.reason || s.ping.status)) + '</div>' : '');
    } else if (step === 2) {
      form = '<label>Owner<input type="text" spellcheck="false" data-draft="owner" value="' + esc(d.owner) + '"></label>'
        + '<label>Репозиторий<input type="text" spellcheck="false" data-draft="repo" value="' + esc(d.repo) + '"></label>'
        + '<label>Ветка<input type="text" spellcheck="false" data-draft="branch" value="' + esc(d.branch) + '"></label>'
        + '<label>GitHub-токен<input type="password" spellcheck="false" data-draft="token" value="" placeholder="' + (d.token ? 'токен сохранён' : 'ghp_... / github_pat_...') + '"></label>'
        + '<p class="curator-hint">Классический токен: scope <b>repo</b> и <b>workflow</b>. Пустой репозиторий — норма: Доктор и коммиттер сами создадут первый файл.</p>'
        + '<div class="curator-row"><button class="ghost-btn" type="button" data-act="check-repo">Проверить доступ</button></div>'
        + (s.access ? '<div class="curator-note">' + (s.access.ok
          ? 'Чтение: ' + (s.access.canRead ? 'да' : 'нет') + ' · Запись: ' + (s.access.canWrite ? 'да' : 'нет')
            + (s.access.empty ? ' · репозиторий пуст (это не ошибка)' : '')
          : 'Ошибка: ' + esc(s.access.reason))
          + '</div>' : '');
    } else if (step === 3) {
      form = '<p class="curator-hint">Создаём чистую память проекта: ARCHITECTURE.md, DEVLOG.md и .ai-rules.md. Существующие файлы не перезаписываются.</p>'
        + '<div class="curator-row"><button class="ghost-btn" type="button" data-act="init-memory">Инициализировать память</button></div>'
        + (s.memory ? '<div class="curator-note">' + (s.memory.committed
          ? 'Создано: ' + esc((s.memory.paths || []).join(', '))
          : 'Память уже готова — ничего не изменено') + '</div>' : '');
    } else if (step === 4) {
      form = '<label>Название проекта<input type="text" data-draft="projectName" value="' + esc(d.projectName) + '"></label>'
        + '<label>Идея в двух-трёх фразах<textarea rows="5" data-draft="idea" placeholder="Что делаем, для кого, какая главная механика">' + esc(d.idea) + '</textarea></label>';
    } else {
      form = '<p class="curator-hint">Готово. Создаём проект и открываем чат Теоретика — идея уйдёт в ТЗ, Техник получит его кнопкой «Передать ТЗ Технику ➔».</p>'
        + '<div class="curator-row"><button class="send-btn" type="button" data-act="create">Создать проект и начать</button></div>';
    }

    root.innerHTML = '<section class="curator">'
      + '<header class="curator__head"><h2>Куратор старта</h2>'
      + '<button class="ghost-btn" type="button" data-act="collapse">Свернуть</button></header>'
      + '<div class="curator__progress">' + progress + '</div>'
      + '<h3 class="curator__title">Шаг ' + step + ' · ' + esc(stepMeta.title) + '</h3>'
      + '<p class="curator__hint">' + esc(stepMeta.hint) + '</p>'
      + form
      + '<div class="curator-row">'
      + '<button class="ghost-btn" type="button" data-act="prev"' + (step === 1 ? ' disabled' : '') + '>Назад</button>'
      + '<button class="ghost-btn" type="button" data-act="next"' + (step === 5 ? ' disabled' : '') + '>Дальше</button>'
      + '<button class="ghost-btn" type="button" data-act="skip">Пропустить куратор</button>'
      + '</div></section>';
  };

  if (!root.__dfCuratorBound) {
    root.__dfCuratorBound = true;
    root.addEventListener('change', (event) => {
      const target = event.target;
      const key = target && target.getAttribute ? target.getAttribute('data-draft') : null;
      if (!key) return;
      onboarding.setDraft({ [key]: target.value });
      if (key === 'provider') draw();
    });
    root.addEventListener('click', async (event) => {
      const target = event.target;
      if (!target || !target.closest) return;
      const dot = target.closest('[data-step]');
      if (dot) { onboarding.setStep(Number(dot.getAttribute('data-step'))); draw(); return; }
      const btn = target.closest('[data-act]');
      if (!btn) return;
      const act = btn.getAttribute('data-act');
      btn.disabled = true;
      try {
        if (act === 'ping') await onboarding.testGateway();
        else if (act === 'save-gateway') { await onboarding.saveGatewayStep(); onNotice('Шлюз сохранён'); }
        else if (act === 'check-repo') await onboarding.testRepo();
        else if (act === 'init-memory') await onboarding.initMemory();
        else if (act === 'create') { const done = await onboarding.finish(); onDone(done); }
        else if (act === 'prev') onboarding.prev();
        else if (act === 'next') onboarding.next();
        else if (act === 'skip') { const s = onboarding.skip(); onDone({ skipped: true, ...s }); }
        else if (act === 'collapse') { onboarding.collapse(true); onDone({ collapsed: true }); }
      } catch (error) {
        onNotice(String((error && error.message) || error), 'error');
      } finally {
        btn.disabled = false;
        draw();
      }
    });
  }

  draw();
  return { redraw: draw, onboarding };
}

export function renderKeysView(root, deps = {}) {
  if (!root) throw new Error('renderKeysView: нужен корневой элемент');
  const { onNotice = () => {}, onActiveGateway = () => {}, getActiveGatewayId = () => null } = deps;
  const state = { gateways: [], activeId: null, busy: false };

  const draw = () => {
    const cards = state.gateways.length
      ? state.gateways.map((gw) => {
        const models = (gw.models || []).map((model) => model.id).join(', ');
        const tokens = ((gw.github && gw.github.tokens) || []).length;
        return '<article class="key-card' + (gw.id === state.activeId ? ' is-active' : '') + '" data-gw="' + esc(gw.id) + '">'
          + '<header class="key-card__head"><b>' + esc(gw.label || 'Шлюз') + '</b>'
          + '<span class="key-card__badge">' + esc(gw.provider || 'custom') + '</span></header>'
          + '<label>Название<input type="text" data-field="label" value="' + esc(gw.label || '') + '"></label>'
          + '<label>Base URL<input type="text" spellcheck="false" data-field="baseUrl" value="' + esc(gw.baseUrl || '') + '"></label>'
          + '<label>API-ключ<input type="password" spellcheck="false" data-field="apiKey" value="" placeholder="' + (gw.apiKey ? 'сохранён' : 'sk-...') + '"></label>'
          + '<label>Модели (через запятую)<input type="text" spellcheck="false" data-field="models" value="' + esc(models) + '"></label>'
          + '<label>GitHub-токен<input type="password" spellcheck="false" data-field="ghToken" value="" placeholder="' + (tokens ? 'сохранено: ' + tokens : 'ghp_...') + '"></label>'
          + '<div class="key-card__row">'
          + '<button class="ghost-btn" type="button" data-act="activate">Сделать активным</button>'
          + '<button class="ghost-btn" type="button" data-act="ping">Ping</button>'
          + '<button class="send-btn" type="button" data-act="save">Сохранить</button>'
          + '</div></article>';
      }).join('')
      : '<div class="feed-note">Ключей пока нет. Добавь шлюз — AITUNNEL, Polza AI, ProxyAPI, OpenRouter или свой URL.</div>';

    root.innerHTML = '<section class="keys-view">'
      + '<header class="keys-view__head"><h2>Ключи</h2>'
      + '<button class="ghost-btn" type="button" data-act="new">+ Новый шлюз</button></header>'
      + cards + '</section>';
  };

  const load = async () => {
    try {
      state.gateways = await listGateways();
      state.activeId = getActiveGatewayId() || (state.gateways[0] ? state.gateways[0].id : null);
      draw();
    } catch (error) {
      onNotice(String((error && error.message) || error), 'error');
    }
  };

  if (!root.__dfKeysBound) {
    root.__dfKeysBound = true;
    root.addEventListener('click', async (event) => {
      const target = event.target;
      if (!target || !target.closest) return;
      const btn = target.closest('[data-act]');
      if (!btn) return;
      const act = btn.getAttribute('data-act');
      const card = btn.closest('[data-gw]');
      const id = card ? card.getAttribute('data-gw') : null;
      const fields = {};
      if (card) card.querySelectorAll('[data-field]').forEach((el) => { fields[el.getAttribute('data-field')] = el.value; });
      btn.disabled = true;
      try {
        if (act === 'new') {
          const created = await saveGateway({ label: 'Новый шлюз', provider: 'aitunnel', baseUrl: 'https://api.aitunnel.ru/v1' });
          state.activeId = created.id;
          onActiveGateway(created.id);
          await load();
        } else if (act === 'activate' && id) {
          state.activeId = id;
          onActiveGateway(id);
          draw();
        } else if (act === 'ping' && card) {
          const gw = state.gateways.find((item) => item.id === id) || {};
          const model = (fields.models || '').split(',')[0].trim() || (gw.models && gw.models[0] ? gw.models[0].id : '');
          const res = await probeGateway({
            baseUrl: fields.baseUrl || gw.baseUrl, apiKey: fields.apiKey || gw.apiKey,
            provider: gw.provider, model
          });
          onNotice(res.ok ? 'Ping ок · ' + (res.latencyMs || 0) + ' мс' : 'Ping: ' + (res.reason || res.status), res.ok ? 'ok' : 'error');
        } else if (act === 'save' && id) {
          const models = String(fields.models || '').split(',').map((item) => item.trim()).filter(Boolean).map((modelId) => ({ id: modelId, enabled: true }));
          await saveGateway({
            id, label: fields.label, baseUrl: fields.baseUrl,
            ...(fields.apiKey ? { apiKey: fields.apiKey } : {}),
            ...(models.length ? { models } : {})
          });
          if (fields.ghToken) await saveGithubToken(id, { label: 'GitHub', token: fields.ghToken });
          onNotice('Шлюз сохранён');
          await load();
        }
      } catch (error) {
        onNotice(String((error && error.message) || error), 'error');
      } finally {
        btn.disabled = false;
      }
    });
  }

  load();
  return { redraw: load, state };
}

export function renderProjectsView(root, deps = {}) {
  if (!root) throw new Error('renderProjectsView: нужен корневой элемент');
  const { onNotice = () => {}, onActiveProject = () => {}, getActiveProjectId = () => null } = deps;
  const state = { projects: [], gateways: [], activeId: null };

  const draw = () => {
    const cards = state.projects.length
      ? state.projects.map((project) => '<article class="project-card' + (project.id === state.activeId ? ' is-active' : '') + '" data-prj="' + esc(project.id) + '">'
        + '<header class="project-card__head"><b>' + esc(project.name) + '</b>'
        + '<span class="project-card__badge">' + esc(project.branch || 'main') + '</span></header>'
        + '<div class="project-card__repo">' + esc((project.repoOwner || '—') + '/' + (project.repoName || '—')) + '</div>'
        + '<div class="project-card__spend">трат: ' + esc(Number((project.spend && project.spend.total) || 0).toFixed(2)) + ' ₽ · лечение: '
        + esc(Number((project.spend && project.spend.doctor) || 0).toFixed(2)) + ' ₽</div>'
        + '<div class="project-card__row">'
        + '<button class="ghost-btn" type="button" data-act="select">Открыть</button>'
        + '<button class="stop-btn" type="button" data-act="delete">Удалить</button>'
        + '</div></article>').join('')
      : '<div class="feed-note">Проектов нет. Заполни поля ниже и нажми «Создать проект» — ключ уже сохранён.</div>';

    const gatewayOptions = state.gateways.map((gw) =>
      '<option value="' + esc(gw.id) + '">' + esc((gw.label || 'Шлюз') + ' · ' + (gw.provider || 'custom')) + '</option>'
    ).join('');

    root.innerHTML = '<section class="projects-view">'
      + '<header class="projects-view__head"><h2>Проекты</h2></header>'
      + cards
      + '<div class="project-new">'
      + '<label>Название<input id="prjName" type="text" value="DualForge AI"></label>'
      + '<label>Owner<input id="prjOwner" type="text" spellcheck="false" placeholder="username"></label>'
      + '<label>Репозиторий<input id="prjRepo" type="text" spellcheck="false" placeholder="dual-forge"></label>'
      + '<label>Ветка<input id="prjBranch" type="text" value="main"></label>'
      + '<label>Шлюз<select id="prjGateway">' + gatewayOptions + '</select></label>'
      + '<button class="send-btn" type="button" data-act="create">Создать проект</button>'
      + '</div></section>';
  };

  const load = async () => {
    try {
      state.projects = await listProjects();
      state.gateways = await listGateways();
      state.activeId = getActiveProjectId() || (state.projects[0] ? state.projects[0].id : null);
      draw();
    } catch (error) {
      onNotice(String((error && error.message) || error), 'error');
    }
  };

  if (!root.__dfProjectsBound) {
    root.__dfProjectsBound = true;
    root.addEventListener('click', async (event) => {
      const target = event.target;
      if (!target || !target.closest) return;
      const btn = target.closest('[data-act]');
      if (!btn) return;
      const act = btn.getAttribute('data-act');
      const card = btn.closest('[data-prj]');
      const id = card ? card.getAttribute('data-prj') : null;
      btn.disabled = true;
      try {
        if (act === 'select' && id) {
          state.activeId = id;
          onActiveProject(id);
          onNotice('Проект открыт');
          await load();
        } else if (act === 'delete' && id) {
          const ok = typeof window !== 'undefined' && window.DFUI && window.DFUI.openModal;
          await deleteProject(id);
          onNotice(ok ? 'Проект удалён' : 'Проект удалён');
          await load();
        } else if (act === 'create') {
          const val = (selector) => {
            const el = root.querySelector(selector);
            return el ? el.value : '';
          };
          const name = val('#prjName') || 'DualForge AI';
          const owner = val('#prjOwner');
          const repo = val('#prjRepo');
          if (!owner || !repo) throw new Error('Укажи Owner и репозиторий');
          const created = await saveProject({
            name, repoOwner: owner, repoName: repo,
            branch: val('#prjBranch') || 'main',
            gatewayId: val('#prjGateway') || null,
            appId: 'com.dualforge.ai'
          });
          state.activeId = created.id;
          onActiveProject(created.id);
          onNotice('Проект создан: ' + created.name);
          await load();
        }
      } catch (error) {
        onNotice(String((error && error.message) || error), 'error');
      } finally {
        btn.disabled = false;
      }
    });
  }

  load();
  return { redraw: load, state };
}
