/**
 * DualForge AI — onboarding.js
 * Мастер старта (полноэкранный оверлей, 5 шагов) + вкладки «Ключи» и «Проекты».
 * Шаги 2 и 5 обязательно фиксируют keyId (профиль ключа + GitHub-токен) в проекте.
 */

import {
  now, listGateways, saveGateway, saveGithubToken,
  listProjects, saveProject, deleteProject, getProject
} from './db.js';
import { createAi } from './ai.js';
import { createGithub, MEMORY_FILES, INITIAL_SEEDS } from './github.js';
import {
  PLATFORM_TEMPLATES, PLATFORM_KEYS, platformTemplate, buildTemplatePatch,
  normalizeEconomy, FALLBACK_MODEL, FALLBACK_PRICING,
  renderTemplatePicker, renderEconomy
} from './economy.js';

export const GATEWAY_TEMPLATES = Object.freeze(
  PLATFORM_KEYS.reduce((acc, key) => {
    const tpl = PLATFORM_TEMPLATES[key];
    acc[key] = {
      id: tpl.id,
      label: tpl.label,
      baseUrl: tpl.baseUrl,
      model: (tpl.modules && tpl.modules.technician) || (tpl.models[0] && tpl.models[0].id) || '',
      currency: tpl.currency,
      rubMode: tpl.rubMode
    };
    return acc;
  }, {})
);

export const CURATOR_STEPS = Object.freeze([
  {
    id: 'gateway',
    index: 1,
    title: 'Шаблон AI-шлюза и ключ',
    hint: 'Выбери площадку — адрес, валюта, модели и цены подставятся сами. Останется вставить ключ и проверить пинг.',
    teacher: {
      title: '📖 Подсказка учителя: где взять ключ и как это работает',
      points: [
        'В «Быстром выборе» нажми площадку и «Подставить шаблон в поля» — Base URL, валюта, модели и цены появятся в форме.',
        'Ключ берётся в личном кабинете площадки, раздел «API keys» / «Ключи». Скопируй строку вида sk-....',
        'Один ключ обслуживает все проекты: второй раз его вводить не нужно, он хранится в разделе «Ключи».',
        'Кнопка «Проверить ключ (ping)» делает настоящий короткий запрос и читает reasoning_content у рассуждающих моделей.',
        'Любое поле остаётся открытым: шаблон только заполняет форму и никогда не перезаписывает твои правки при сохранении.',
        'Пустая модель не блокирует сохранение: подставится ' + FALLBACK_MODEL + ' (' + FALLBACK_PRICING.priceIn + ' / ' + FALLBACK_PRICING.priceOut + ').'
      ]
    }
  },
  {
    id: 'repo',
    index: 2,
    title: 'GitHub и права токена',
    hint: 'Owner, репозиторий, ветка и токен. Пустой репозиторий — норма, а не ошибка прав.',
    teacher: {
      title: '📖 Подсказка учителя: где взять токен и что отметить',
      points: [
        'На телефоне: github.com → Settings → Developer settings → Personal access tokens → Tokens (classic) → Generate new token.',
        'Обязательные галочки: repo (доступ к репозиториям) и workflow (права на .github/workflows, иначе APK не соберётся).',
        'Owner — твой логин или организация: github.com/USERNAME/REPO. Ветка обычно main.',
        'Токен показывается один раз — скопируй сразу. Вид: ghp_... (classic) или github_pat_... (fine-grained).',
        'Пустой репозиторий проверяется без ложных ошибок: доступ на запись определяется по permissions.push.',
        'Токен сохраняется в профиле ключа (keyId) и не слетает после закрытия Мастера.'
      ]
    }
  },
  {
    id: 'memory',
    index: 3,
    title: 'Инициализация памяти',
    hint: 'Три файла памяти — карта проекта, журнал и правила. Существующие файлы не перезаписываются.',
    teacher: {
      title: '📖 Подсказка учителя: зачем три файла памяти',
      points: [
        'ARCHITECTURE.md — карта модулей: кто за что отвечает и какие контракты нельзя ломать. Дерево файлов обновляется в блоке DF:TREE.',
        'DEVLOG.md — журнал разработки: что сделано и почему. Экономит токены — модель читает историю, а не переспрашивает.',
        '.ai-rules.md — правила проекта: модули 150–300 строк, файл выдаётся целиком, экспорты не меняются.',
        'Память читают Техник и Доктор, поэтому ответы попадают в архитектуру, а не в воздух.',
        'Кнопка создаёт только отсутствующие файлы — твои тексты остаются нетронутыми.'
      ]
    }
  },
  {
    id: 'idea',
    index: 4,
    title: 'Интервью идеи',
    hint: 'Две-три фразы: что делаем, для кого, какая главная механика. Дальше это превратится в ТЗ.',
    teacher: {
      title: '📖 Подсказка учителя: как сэкономить бюджет на старте',
      points: [
        'Пиши идею коротко: лишние абзацы — это лишние входные токены в каждом запросе.',
        'Начинай на тарифе «Эконом» (' + FALLBACK_MODEL + '), код — на «Знатоке»: так тратится в разы меньше.',
        'Глубину памяти чата держи 2–4 сообщения: старый код автоматически вырезается из истории.',
        '«+ Новый чат» с чистого листа убирает старую переписку: помощник опирается только на .md памяти.',
        'Предупреждающий лимит бюджета настраивается в «Ключи → Экономика», там же расход по каждому режиму.'
      ]
    }
  },
  {
    id: 'start',
    index: 5,
    title: 'Первый коммит и старт',
    hint: 'Готово: создаём проект, привязываем ключ и открываем чат Теоретика.',
    teacher: {
      title: '📖 Подсказка учителя: что произойдёт после нажатия',
      points: [
        'Создаётся профиль проекта: репозиторий, ветка, keyId шлюза и счётчики расходов по режимам.',
        'GitHub Actions соберёт app-debug.apk — файл появится в Artifacts запуска, ссылка в «Докторе» и шапке 🌐.',
        'Перед каждым коммитом создаётся снапшот (до 50 версий) — откат доступен в «История версий».',
        'Ошибки сборки лечатся в «Докторе»: он сам заберёт аннотации упавшего шага и предложит патч.',
        'Новый проект позже поднимается в два клика: keyId и токен уже сохранены.'
      ]
    }
  }
]);

const esc = (value) => String(value == null ? '' : value)
  .replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));

export function blankGatewayDraft(providerId = 'aitunnel') {
  const tpl = GATEWAY_TEMPLATES[providerId] || GATEWAY_TEMPLATES.custom || {
    id: 'custom', label: 'Свой вариант', baseUrl: '', model: '', currency: 'RUB', rubMode: true
  };
  return {
    templateId: tpl.id,
    label: tpl.label,
    provider: tpl.id,
    baseUrl: tpl.baseUrl,
    apiKey: '',
    model: tpl.model,
    owner: '',
    repo: '',
    branch: 'main',
    token: '',
    idea: '',
    projectName: 'DualForge AI'
  };
}

export async function probeGateway({ baseUrl, apiKey, provider = 'custom', model = '', timeoutMs = 60000 } = {}) {
  if (!baseUrl) return { ok: false, reason: 'Base URL не задан' };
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
  if (!token) return { ok: false, reason: 'токен не задан', canRead: false, canWrite: false, empty: false };
  if (!owner || !repo) return { ok: false, reason: 'нужны owner и репозиторий', canRead: false, canWrite: false, empty: false };
  const gh = createGithub({ token, owner, repo, branch });
  try {
    const access = await gh.checkAccess();
    return { ...access, checkedAt: now() };
  } catch (error) {
    return { ok: false, reason: String((error && error.message) || error), canRead: false, canWrite: false, empty: false };
  }
}

export async function initProjectMemory(gh, options = {}) {
  if (!gh) throw new Error('initProjectMemory: нужен GitHub-клиент');
  const seeds = { ...INITIAL_SEEDS };
  if (options.idea) {
    seeds['ARCHITECTURE.md'] = '# ARCHITECTURE.md\n\n## Идея проекта\n\n' + String(options.idea).slice(0, 2000)
      + '\n\n## Дерево файлов\n\n<!-- DF:TREE:START -->\n- (пока нет файлов)\n<!-- DF:TREE:END -->\n';
  }
  const existing = await gh.getMemoryFiles().catch(() => ({ files: {}, missing: MEMORY_FILES.slice() }));
  const entries = [];
  for (const path of MEMORY_FILES) {
    if (!existing.files || !existing.files[path]) entries.push({ path, content: seeds[path] || INITIAL_SEEDS[path] || '' });
  }
  if (!entries.length) return { committed: false, paths: [], reason: 'memory-exists' };
  const result = await gh.commitEntries(entries, options.message || 'DualForge: инициализация памяти проекта');
  return { committed: true, paths: entries.map((entry) => entry.path), result };
}

export async function attachKeyToProject(projectId, keyId) {
  if (!projectId || !keyId) return null;
  const project = await getProject(projectId).catch(() => null);
  if (!project) return null;
  const saved = await saveProject({ id: projectId, keyId, gatewayId: keyId });
  return saved || null;
}

export function createOnboarding(deps = {}) {
  const { eco = null, onNotice = () => {}, onEvent = () => {} } = deps;

  const ecoRef = () => {
    const value = typeof eco === 'function' ? eco() : eco;
    return value && typeof value.applyTemplateToGateway === 'function' ? value : null;
  };

  const state = {
    step: 1,
    busy: false,
    collapsed: false,
    skipped: false,
    draft: blankGatewayDraft('aitunnel'),
    templateId: 'aitunnel',
    economyDraft: null,
    substituted: '',
    gatewayId: null,
    keyId: null,
    projectId: null,
    ping: null,
    access: null,
    memory: null,
    log: []
  };

  const snapshot = () => ({
    step: state.step,
    busy: state.busy,
    collapsed: state.collapsed,
    skipped: state.skipped,
    templateId: state.templateId,
    substituted: state.substituted,
    keyId: state.keyId,
    draft: {
      ...state.draft,
      apiKey: state.draft.apiKey ? '***' : '',
      token: state.draft.token ? '***' : ''
    },
    gatewayId: state.gatewayId,
    projectId: state.projectId,
    ping: state.ping,
    access: state.access,
    memory: state.memory,
    log: state.log.slice(-8)
  });

  const emit = (type, payload = {}) => {
    state.log.push({ type, at: now() });
    onEvent(type, { ...payload, state: snapshot() });
  };

  function setDraft(patch = {}) {
    state.draft = { ...state.draft, ...patch };
    if (patch.templateId) state.templateId = patch.templateId;
    if (patch.provider && GATEWAY_TEMPLATES[patch.provider] && !patch.baseUrl) {
      const tpl = GATEWAY_TEMPLATES[patch.provider];
      if (tpl.baseUrl) state.draft.baseUrl = tpl.baseUrl;
    }
    emit('onboarding:draft');
    return state.draft;
  }

  function setStep(step) {
    state.step = Math.min(CURATOR_STEPS.length, Math.max(1, Number(step) || 1));
    emit('onboarding:step', { note: String(state.step) });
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
    state.substituted = '';
    emit('onboarding:reset');
    return snapshot();
  }

  async function applyTemplate(templateId = 'aitunnel') {
    const patch = buildTemplatePatch(templateId);
    state.templateId = patch.templateId;
    state.economyDraft = patch.economy;
    setDraft({
      templateId: patch.templateId,
      provider: patch.gateway.provider,
      baseUrl: patch.gateway.baseUrl,
      label: patch.gateway.label,
      model: (patch.economy.modules && patch.economy.modules.technician)
        || (patch.models[0] && patch.models[0].id)
        || ''
    });
    const economy = ecoRef();
    if (economy) await economy.applyTemplateToGateway(templateId).catch(() => null);
    if (state.gatewayId) {
      await saveGateway({
        id: state.gatewayId,
        label: patch.gateway.label,
        provider: patch.gateway.provider,
        baseUrl: patch.gateway.baseUrl,
        models: patch.models
      }).catch(() => null);
    }
    emit('onboarding:template', { note: patch.templateId });
    return patch;
  }

  async function saveGatewayStep() {
    const draft = state.draft;
    if (!draft.baseUrl) throw new Error('Укажи Base URL шлюза');
    if (!draft.apiKey) throw new Error('Укажи API-ключ шлюза');
    const typedModel = String(draft.model || '').trim();
    const model = typedModel || FALLBACK_MODEL;
    state.busy = true;
    try {
      const payload = {
        id: state.gatewayId || undefined,
        label: draft.label || platformTemplate(state.templateId).label,
        provider: draft.provider || 'custom',
        baseUrl: draft.baseUrl,
        apiKey: draft.apiKey,
        models: [{ id: model, enabled: true, custom: true }]
      };
      if (state.economyDraft) payload.economy = normalizeEconomy(state.economyDraft);
      const saved = await saveGateway(payload);
      state.gatewayId = saved.id;
      state.keyId = saved.id;
      state.substituted = typedModel ? '' : FALLBACK_MODEL;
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
        baseUrl: state.draft.baseUrl,
        apiKey: state.draft.apiKey,
        provider: state.draft.provider,
        model: state.draft.model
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
        token: state.draft.token,
        owner: state.draft.owner,
        repo: state.draft.repo,
        branch: state.draft.branch || 'main'
      });
      state.access = result;

      if (result.ok && state.draft.token) {
        if (!state.gatewayId) await saveGatewayStep().catch(() => null);
        if (state.gatewayId) {
          const token = await saveGithubToken(state.gatewayId, {
            label: 'GitHub · ' + state.draft.owner + '/' + state.draft.repo,
            token: state.draft.token
          }).catch(() => null);
          state.keyId = (token && token.id) || state.gatewayId;
        }
      }

      if (state.projectId && state.keyId) await attachKeyToProject(state.projectId, state.keyId).catch(() => null);

      emit('onboarding:access', { note: String(result.reason || result.status || '') });
      return result;
    } finally {
      state.busy = false;
    }
  }

  async function initMemory() {
    if (!state.draft.token || !state.draft.owner || !state.draft.repo) {
      throw new Error('Сначала подключи GitHub-репозиторий на шаге 2');
    }
    state.busy = true;
    try {
      const gh = createGithub({
        token: state.draft.token,
        owner: state.draft.owner,
        repo: state.draft.repo,
        branch: state.draft.branch || 'main'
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
    const draft = state.draft;
    if (!state.gatewayId) await saveGatewayStep();
    const keyId = state.keyId || state.gatewayId;
    const project = await saveProject({
      id: state.projectId || undefined,
      name: draft.projectName || 'DualForge AI',
      repoOwner: draft.owner || '',
      repoName: draft.repo || '',
      branch: draft.branch || 'main',
      gatewayId: state.gatewayId || keyId,
      keyId: keyId || null,
      appId: 'com.dualforge.ai'
    });
    state.projectId = project.id;
    if (keyId) {
      await attachKeyToProject(project.id, keyId).catch(() => null);
      await saveProject({ id: project.id, keyId }).catch(() => null);
    }
    emit('onboarding:project', { note: project.id + ':' + (keyId || '') });
    return project;
  }

  async function finish() {
    const project = state.projectId ? await getProject(state.projectId) : null;
    const saved = project || await createProject();
    if (saved && (state.keyId || state.gatewayId)) {
      await saveProject({ id: saved.id, keyId: state.keyId || state.gatewayId }).catch(() => null);
    }
    state.skipped = true;
    state.collapsed = true;
    emit('onboarding:done', { note: saved.id });
    return {
      gatewayId: state.gatewayId,
      keyId: state.keyId || state.gatewayId,
      projectId: saved.id
    };
  }

  return {
    state,
    getState: snapshot,
    setDraft,
    setStep,
    next,
    prev,
    skip,
    collapse,
    reset,
    applyTemplate,
    saveGatewayStep,
    testGateway,
    testRepo,
    initMemory,
    createProject,
    finish
  };
}

export function renderOnboarding(root, onboarding, options = {}) {
  if (!root) throw new Error('renderOnboarding: нужен корневой элемент');

  root.classList.add('curator-overlay');
  root.hidden = false;

  root.__dfCuratorOptions = {
    onNotice: options.onNotice || (() => {}),
    onDone: options.onDone || (() => {}),
    onClose: options.onClose || (() => {}),
    eco: options.eco || null
  };

  const getOptions = () => root.__dfCuratorOptions || {};

  const draw = () => {
    const opts = getOptions();
    const state = onboarding.getState();
    const draft = state.draft;
    const step = state.step;
    const total = CURATOR_STEPS.length;
    const meta = CURATOR_STEPS[step - 1] || CURATOR_STEPS[0];
    const template = platformTemplate(state.templateId);

    const progress = CURATOR_STEPS.map((item) => {
      const cls = item.index === step ? 'is-active' : (item.index < step ? 'is-done' : '');
      return '<button class="curator-dot ' + cls + '" type="button" data-step="' + item.index + '">' + item.index + '</button>';
    }).join('');

    const teacher = '<div class="curator-teacher">'
      + '<b>' + esc(meta.teacher.title) + '</b>'
      + '<ul>' + meta.teacher.points.map((point) => '<li>' + esc(point) + '</li>').join('') + '</ul>'
      + '</div>';

    let form = '';

    if (step === 1) {
      form = '<div id="dfCuratorTemplates"></div>'
        + '<label class="field"><span class="field__label">Название шлюза</span>'
        + '<input type="text" data-draft="label" value="' + esc(draft.label) + '" placeholder="Мой AITUNNEL"></label>'
        + '<label class="field"><span class="field__label">Base URL (можно править вручную)</span>'
        + '<input type="text" spellcheck="false" data-draft="baseUrl" value="' + esc(draft.baseUrl) + '" placeholder="https://api.aitunnel.ru/v1"></label>'
        + '<label class="field"><span class="field__label">API-ключ</span>'
        + '<input type="password" spellcheck="false" data-draft="apiKey" value="" placeholder="' + (draft.apiKey ? 'ключ сохранён' : 'sk-...') + '"></label>'
        + '<label class="field"><span class="field__label">ID модели (главнее пресета)</span>'
        + '<input type="text" spellcheck="false" data-draft="model" value="' + esc(draft.model) + '" placeholder="' + esc(FALLBACK_MODEL) + '"></label>'
        + '<div class="curator-row">'
        + '<button class="ghost-btn" type="button" data-act="ping">Проверить ключ (ping)</button>'
        + '<button class="ghost-btn" type="button" data-act="save-gateway">Сохранить шлюз</button>'
        + '</div>'
        + '<p class="panel__hint">Валюта шаблона: ' + esc(template.currency) + ' · «цены в рублях»: ' + (template.rubMode ? 'вкл' : 'выкл') + '</p>'
        + (state.substituted
          ? '<div class="curator-note">Пустая модель заменена на ' + esc(state.substituted)
            + ' (' + esc(FALLBACK_PRICING.priceIn) + ' / ' + esc(FALLBACK_PRICING.priceOut) + ')</div>'
          : '')
        + (state.ping
          ? '<div class="curator-note">' + (state.ping.ok
            ? 'Ок · ' + esc(state.ping.model || draft.model) + ' · ' + esc(state.ping.latencyMs) + ' мс · '
              + esc(String(state.ping.answer || state.ping.reasoning || '').slice(0, 180))
            : 'Ошибка: ' + esc(state.ping.reason || state.ping.status))
            + '</div>'
          : '');
    } else if (step === 2) {
      form = '<label class="field"><span class="field__label">Owner (логин или организация)</span>'
        + '<input type="text" spellcheck="false" data-draft="owner" value="' + esc(draft.owner) + '" placeholder="username"></label>'
        + '<label class="field"><span class="field__label">Репозиторий</span>'
        + '<input type="text" spellcheck="false" data-draft="repo" value="' + esc(draft.repo) + '" placeholder="dual-forge"></label>'
        + '<label class="field"><span class="field__label">Ветка</span>'
        + '<input type="text" spellcheck="false" data-draft="branch" value="' + esc(draft.branch) + '"></label>'
        + '<label class="field"><span class="field__label">GitHub-токен</span>'
        + '<input type="password" spellcheck="false" data-draft="token" value="" placeholder="' + (draft.token ? 'токен сохранён' : 'ghp_... / github_pat_...') + '"></label>'
        + '<div class="curator-row"><button class="ghost-btn" type="button" data-act="check-repo">Проверить доступ</button></div>'
        + (state.access
          ? '<div class="curator-note">' + (state.access.ok
            ? 'Чтение: ' + (state.access.canRead ? 'да' : 'нет') + ' · Запись: ' + (state.access.canWrite ? 'да' : 'нет')
              + (state.access.empty ? ' · репозиторий пуст — это норма' : ' · ветка ' + esc(state.access.branch || draft.branch))
            : 'Ошибка: ' + esc(state.access.reason))
            + '</div>'
          : '')
        + (state.keyId ? '<p class="panel__hint">Профиль ключа: ' + esc(state.keyId) + '</p>' : '');
    } else if (step === 3) {
      form = '<p class="panel__hint">Создаём ARCHITECTURE.md, DEVLOG.md и .ai-rules.md. Существующие файлы не перезаписываются.</p>'
        + '<div class="curator-row"><button class="ghost-btn" type="button" data-act="init-memory">Инициализировать память</button></div>'
        + (state.memory
          ? '<div class="curator-note">' + (state.memory.committed
            ? 'Создано: ' + esc((state.memory.paths || []).join(', '))
            : 'Память уже готова — ничего не изменено')
            + '</div>'
          : '');
    } else if (step === 4) {
      form = '<label class="field"><span class="field__label">Название проекта</span>'
        + '<input type="text" data-draft="projectName" value="' + esc(draft.projectName) + '"></label>'
        + '<label class="field"><span class="field__label">Идея в двух-трёх фразах</span>'
        + '<textarea rows="5" data-draft="idea" placeholder="Что делаем, для кого, какая главная механика">' + esc(draft.idea) + '</textarea></label>';
    } else {
      form = '<div class="curator-note">Шлюз: ' + esc(draft.label || '—') + ' · модель: ' + esc(draft.model || FALLBACK_MODEL)
        + '<br>Репозиторий: ' + esc((draft.owner || '—') + '/' + (draft.repo || '—')) + ' · ветка ' + esc(draft.branch || 'main')
        + '<br>KeyId (профиль ключа + GitHub-токен): ' + esc(state.keyId || state.gatewayId || 'будет создан')
        + '<br>Память: ' + (state.memory && state.memory.committed ? 'создана' : 'будет создана при необходимости')
        + '</div>';
    }

    const nextLabel = step === total ? 'Создать проект' : 'Далее';

    root.innerHTML = '<div class="curator-overlay__head">'
      + '<div class="curator-overlay__headline">'
      + '<span class="curator-overlay__title">🚀 Мастер старта</span>'
      + '<span class="curator-overlay__step">' + step + '/' + total + '</span>'
      + '</div>'
      + '<button class="hdr-btn" type="button" data-act="close" aria-label="Закрыть Мастер старта">×</button>'
      + '</div>'
      + '<div class="curator-overlay__progress">' + progress + '</div>'
      + '<div class="curator-overlay__body">'
      + '<section class="curator">'
      + '<h3 class="curator__title">' + esc(meta.title) + '</h3>'
      + '<p class="curator__hint">' + esc(meta.hint) + '</p>'
      + teacher
      + form
      + '</section>'
      + '</div>'
      + '<div class="curator-overlay__foot">'
      + '<button class="ghost-btn" type="button" data-act="prev"' + (step === 1 ? ' disabled' : '') + '>Назад</button>'
      + '<button class="ghost-btn" type="button" data-act="skip">Пропустить</button>'
      + '<button class="send-btn" type="button" data-act="next">' + esc(nextLabel) + '</button>'
      + '</div>';

    if (step === 1) {
      const host = root.querySelector('#dfCuratorTemplates');
      if (host) {
        const economy = opts.eco;
        if (economy) {
          renderTemplatePicker(host, economy, {
            onNotice: opts.onNotice,
            onApply: async (templateId) => {
              await onboarding.applyTemplate(templateId);
              opts.onNotice('Шаблон применён: ' + platformTemplate(templateId).label, 'ok');
              draw();
            }
          });
        } else {
          host.innerHTML = '<p class="panel__hint">Экономика ещё не загружена — шаблоны появятся после сохранения шлюза.</p>';
        }
      }
    }
  };

  if (!root.__dfCuratorBound) {
    root.__dfCuratorBound = true;

    root.addEventListener('change', (event) => {
      const target = event.target;
      const key = target && target.getAttribute ? target.getAttribute('data-draft') : null;
      if (!key) return;
      onboarding.setDraft({ [key]: target.value });
    });

    root.addEventListener('click', async (event) => {
      const target = event.target;
      if (!target || !target.closest) return;
      const opts = getOptions();

      const dot = target.closest('[data-step]');
      if (dot) {
        onboarding.setStep(Number(dot.getAttribute('data-step')));
        draw();
        return;
      }

      const btn = target.closest('[data-act]');
      if (!btn) return;
      const act = btn.getAttribute('data-act');
      btn.disabled = true;

      try {
        if (act === 'close') {
          opts.onClose();
          return;
        }
        if (act === 'ping') {
          await onboarding.testGateway();
        } else if (act === 'save-gateway') {
          await onboarding.saveGatewayStep();
          opts.onNotice('Шлюз сохранён', 'ok');
        } else if (act === 'check-repo') {
          await onboarding.testRepo();
        } else if (act === 'init-memory') {
          await onboarding.initMemory();
        } else if (act === 'prev') {
          onboarding.prev();
        } else if (act === 'skip') {
          const snap = onboarding.skip();
          opts.onDone({ skipped: true, gatewayId: snap.gatewayId, keyId: snap.keyId, projectId: snap.projectId });
          return;
        } else if (act === 'next') {
          const state = onboarding.getState();
          if (state.step >= CURATOR_STEPS.length) {
            const done = await onboarding.finish();
            opts.onDone(done);
            return;
          }
          onboarding.next();
        }
      } catch (error) {
        opts.onNotice(String((error && error.message) || error), 'error');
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
  const {
    onNotice = () => {},
    onActiveGateway = () => {},
    getActiveGatewayId = () => null,
    economy = null,
    onChanged = null,
    onOpenCurator = null,
    activeMode = 'technician'
  } = deps;
  const state = { gateways: [], activeId: null, loading: false };

  const providerOptions = (current) => PLATFORM_KEYS
    .map((key) => '<option value="' + esc(key) + '"' + (String(current) === key ? ' selected' : '') + '>'
      + esc(PLATFORM_TEMPLATES[key].label) + '</option>')
    .join('');

  const draw = () => {
    const cards = state.gateways.length
      ? state.gateways.map((gw) => {
        const models = (gw.models || []).map((model) => model.id).join(', ');
        const tokens = ((gw.github && gw.github.tokens) || []).length;
        return '<article class="key-card' + (gw.id === state.activeId ? ' is-active' : '') + '" data-gw="' + esc(gw.id) + '">'
          + '<header class="key-card__head"><b>' + esc(gw.label || 'Шлюз') + '</b>'
          + '<span class="key-card__badge">' + esc(gw.provider || 'custom') + '</span></header>'
          + '<label class="field"><span class="field__label">Название шлюза</span>'
          + '<input type="text" data-field="label" value="' + esc(gw.label || '') + '"></label>'
          + '<label class="field"><span class="field__label">Площадка (шаблон)</span>'
          + '<select data-field="provider">' + providerOptions(gw.provider || 'custom') + '</select></label>'
          + '<label class="field"><span class="field__label">Base URL</span>'
          + '<input type="text" spellcheck="false" data-field="baseUrl" value="' + esc(gw.baseUrl || '') + '"></label>'
          + '<label class="field"><span class="field__label">API-ключ</span>'
          + '<input type="password" spellcheck="false" data-field="apiKey" value="" placeholder="' + (gw.apiKey ? 'сохранён' : 'sk-...') + '"></label>'
          + '<label class="field"><span class="field__label">Модели через запятую</span>'
          + '<input type="text" spellcheck="false" data-field="models" value="' + esc(models) + '"></label>'
          + '<label class="field"><span class="field__label">GitHub-токен</span>'
          + '<input type="password" spellcheck="false" data-field="ghToken" value="" placeholder="' + (tokens ? 'сохранено: ' + tokens : 'ghp_...') + '"></label>'
          + '<div class="key-card__row">'
          + '<button class="ghost-btn" type="button" data-act="activate">Сделать активным</button>'
          + '<button class="ghost-btn" type="button" data-act="ping">Ping</button>'
          + '<button class="send-btn" type="button" data-act="save">Сохранить</button>'
          + '</div></article>';
      }).join('')
      : '<div class="feed-note">Шлюзов пока нет. Нажми «Новый шлюз» или открой Мастер старта — один ключ работает для всех проектов.</div>';

    root.innerHTML = '<section class="keys-view">'
      + '<header class="keys-view__head"><h2>Ключи, модули и тарифы</h2>'
      + '<div class="keys-view__row">'
      + '<button class="ghost-btn" type="button" data-act="reload">Обновить</button>'
      + '<button class="ghost-btn" type="button" data-act="curator">🚀 Мастер старта</button>'
      + '<button class="ghost-btn" type="button" data-act="new">+ Новый шлюз</button>'
      + '</div></header>'
      + '<div id="dfKeysTemplates"></div>'
      + cards
      + '<div id="dfKeysEconomy"></div>'
      + '</section>';

    const tplHost = root.querySelector('#dfKeysTemplates');
    if (tplHost) {
      if (economy) {
        renderTemplatePicker(tplHost, economy, {
          onNotice,
          onApply: async (templateId) => {
            onNotice('Шаблон применён: ' + platformTemplate(templateId).label, 'ok');
            if (typeof onChanged === 'function') await onChanged();
          }
        });
      } else {
        tplHost.innerHTML = '<div class="feed-note">Добавь и активируй шлюз — тогда появятся шаблоны площадок.</div>';
      }
    }

    const ecoHost = root.querySelector('#dfKeysEconomy');
    if (ecoHost) {
      if (economy) renderEconomy(ecoHost, economy, { onNotice, showTemplates: false, activeMode });
      else ecoHost.innerHTML = '<div class="feed-note">Модули и тарифы станут доступны после создания шлюза.</div>';
    }
  };

  const load = async () => {
    state.loading = true;
    try {
      state.gateways = await listGateways();
      state.activeId = getActiveGatewayId() || (state.gateways[0] ? state.gateways[0].id : null);
      draw();
    } catch (error) {
      onNotice(String((error && error.message) || error), 'error');
    } finally {
      state.loading = false;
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
      if (card) {
        card.querySelectorAll('[data-field]').forEach((element) => {
          fields[element.getAttribute('data-field')] = element.value;
        });
      }
      btn.disabled = true;
      try {
        if (act === 'reload') {
          await load();
        } else if (act === 'curator') {
          if (typeof onOpenCurator === 'function') onOpenCurator();
        } else if (act === 'new') {
          const template = platformTemplate('aitunnel');
          const created = await saveGateway({
            label: 'Новый шлюз',
            provider: template.provider,
            baseUrl: template.baseUrl
          });
          state.activeId = created.id;
          onActiveGateway(created.id);
          if (typeof onChanged === 'function') await onChanged();
          else await load();
        } else if (act === 'activate' && id) {
          state.activeId = id;
          onActiveGateway(id);
          if (typeof onChanged === 'function') await onChanged();
          else draw();
        } else if (act === 'ping' && card) {
          const gw = state.gateways.find((item) => item.id === id) || {};
          const model = String(fields.models || '').split(',').map((item) => item.trim()).filter(Boolean)[0]
            || ((gw.models && gw.models[0] && gw.models[0].id) || FALLBACK_MODEL);
          const result = await probeGateway({
            baseUrl: fields.baseUrl || gw.baseUrl,
            apiKey: fields.apiKey || gw.apiKey,
            provider: fields.provider || gw.provider,
            model
          });
          onNotice(result.ok
            ? 'Ping ок · ' + (result.latencyMs || 0) + ' мс'
            : 'Ping: ' + (result.reason || result.status), result.ok ? 'ok' : 'error');
        } else if (act === 'save' && id) {
          const models = String(fields.models || '')
            .split(',').map((item) => item.trim()).filter(Boolean)
            .map((modelId) => ({ id: modelId, enabled: true }));
          const provider = fields.provider || 'custom';
          const template = platformTemplate(provider);
          const payload = {
            id,
            label: fields.label || 'Шлюз',
            provider,
            baseUrl: fields.baseUrl || template.baseUrl || ''
          };
          if (fields.apiKey) payload.apiKey = fields.apiKey;
          if (models.length) payload.models = models;
          await saveGateway(payload);
          if (fields.ghToken) await saveGithubToken(id, { label: 'GitHub', token: fields.ghToken });
          onNotice('Шлюз сохранён', 'ok');
          state.activeId = getActiveGatewayId() || id;
          if (typeof onChanged === 'function') await onChanged();
          else await load();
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
  const {
    onNotice = () => {},
    onActiveProject = () => {},
    getActiveProjectId = () => null,
    onOpenCurator = null,
    gatewayId = null
  } = deps;
  const state = { projects: [], gateways: [], activeId: null };

  const draw = () => {
    const cards = state.projects.length
      ? state.projects.map((project) => '<article class="project-card' + (project.id === state.activeId ? ' is-active' : '') + '" data-prj="' + esc(project.id) + '">'
        + '<header class="project-card__head"><b>' + esc(project.name) + '</b>'
        + '<span class="project-card__badge">' + esc(project.branch || 'main') + '</span></header>'
        + '<div class="project-card__repo">' + esc((project.repoOwner || '—') + '/' + (project.repoName || '—')) + '</div>'
        + '<div class="project-card__spend">всего: ' + esc(Number((project.spend && project.spend.total) || 0).toFixed(2)) + ' ₽ · лечение: '
        + esc(Number((project.spend && project.spend.doctor) || 0).toFixed(2)) + ' ₽'
        + (project.keyId ? ' · keyId: ' + esc(project.keyId) : ' · keyId не привязан') + '</div>'
        + '<div class="project-card__row">'
        + '<button class="ghost-btn" type="button" data-act="select">Открыть</button>'
        + '<button class="stop-btn" type="button" data-act="delete">Удалить</button>'
        + '</div></article>').join('')
      : '<div class="feed-note">Проектов нет. Ключ уже сохранён — создай проект в два клика или запусти Мастер старта.</div>';

    const gatewayOptions = state.gateways.map((gw) =>
      '<option value="' + esc(gw.id) + '"' + (gw.id === gatewayId ? ' selected' : '') + '>'
      + esc((gw.label || 'Шлюз') + ' · ' + (gw.provider || 'custom')) + '</option>'
    ).join('');

    root.innerHTML = '<section class="projects-view">'
      + '<header class="projects-view__head"><h2>Проекты</h2>'
      + '<div class="keys-view__row">'
      + '<button class="ghost-btn" type="button" data-act="curator">🚀 Мастер старта</button>'
      + '<button class="ghost-btn" type="button" data-act="reload">Обновить</button>'
      + '</div></header>'
      + cards
      + '<div class="project-new">'
      + '<label class="field"><span class="field__label">Название проекта</span>'
      + '<input id="prjName" type="text" value="DualForge AI"></label>'
      + '<label class="field"><span class="field__label">Owner</span>'
      + '<input id="prjOwner" type="text" spellcheck="false" placeholder="username"></label>'
      + '<label class="field"><span class="field__label">Репозиторий</span>'
      + '<input id="prjRepo" type="text" spellcheck="false" placeholder="dual-forge"></label>'
      + '<label class="field"><span class="field__label">Ветка</span>'
      + '<input id="prjBranch" type="text" value="main"></label>'
      + '<label class="field"><span class="field__label">Шлюз (keyId)</span>'
      + '<select id="prjGateway">' + gatewayOptions + '</select></label>'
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
        if (act === 'reload') {
          await load();
        } else if (act === 'curator') {
          if (typeof onOpenCurator === 'function') onOpenCurator();
        } else if (act === 'select' && id) {
          state.activeId = id;
          onActiveProject(id);
          onNotice('Проект открыт', 'ok');
          await load();
        } else if (act === 'delete' && id) {
          await deleteProject(id);
          onNotice('Проект удалён (файлы в GitHub не тронуты)', 'ok');
          await load();
        } else if (act === 'create') {
          const value = (selector) => {
            const element = root.querySelector(selector);
            return element ? element.value : '';
          };
          const owner = value('#prjOwner');
          const repo = value('#prjRepo');
          if (!owner || !repo) throw new Error('Укажи Owner и репозиторий');
          const keyId = value('#prjGateway') || gatewayId || null;
          const created = await saveProject({
            name: value('#prjName') || 'DualForge AI',
            repoOwner: owner,
            repoName: repo,
            branch: value('#prjBranch') || 'main',
            gatewayId: keyId,
            keyId,
            appId: 'com.dualforge.ai'
          });
          state.activeId = created.id;
          onActiveProject(created.id);
          onNotice('Проект создан: ' + created.name, 'ok');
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
