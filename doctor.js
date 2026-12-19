/**
 * DualForge AI — doctor.js
 * Вкладка «Доктор»: улики из GitHub Actions, ручная ошибка с экрана телефона,
 * диагноз простым языком и лечение одним патчем с пушем в репозиторий.
 */

import { now, accountUsage } from './db.js';
import { FILE_FENCE } from './ai.js';
import { isCodePath, isBinaryPath, normalizeRepoPath } from './github.js';
import { parseResponse, evaluateFiles, formatGuardReport } from './parser.js';

export const DOCTOR_DEFAULTS = Object.freeze({
  role: 'technician',
  strategy: 'fix',
  maxFiles: 6,
  maxErrorChars: 6000,
  maxLogChars: 4000,
  softLimit: 3,
  guard: { targetMin: 150, targetMax: 400, warnMax: 650 }
});

export const ERROR_KINDS = Object.freeze([
  { id: 'syntax', label: 'Синтаксис', re: /SyntaxError|Unexpected token|Unexpected end of input|Unterminated/i, advice: 'Проверь парность скобок и кавычек — файл обрезан или содержит лишний фрагмент.' },
  { id: 'type', label: 'Типы и undefined', re: /TypeError|is not a function|Cannot read propert|undefined is not an object|of null/i, advice: 'Значение приходит пустым: нужен guard до обращения к свойству.' },
  { id: 'reference', label: 'Область видимости', re: /ReferenceError|is not defined/i, advice: 'Идентификатор не объявлен либо имя импорта не совпало с экспортом.' },
  { id: 'import', label: 'ES-модули', re: /Failed to resolve module|does not provide an export|import .* not found|Cannot use import statement/i, advice: 'Сверь экспортируемые имена с импортами — контракт модулей сломан.' },
  { id: 'network', label: 'Сеть и CORS', re: /CORS|Failed to fetch|NetworkError|CapacitorHttp|net::ERR/i, advice: 'Запрос не ушёл: проверь baseUrl, ключ и нативный режим CapacitorHttp.' },
  { id: 'auth', label: 'Доступ и ключи', re: /401|403|Bad credentials|rate limit|Resource not accessible|scope/i, advice: 'Права токена: нужен scope repo и workflow, ключ шлюза должен быть активным.' },
  { id: 'gradle', label: 'Gradle и Android', re: /gradlew|Gradle|compileDebug|SDK location|Android SDK|Execution failed for task/i, advice: 'Проверь Java 17, build-tools и шаг cap sync в workflow.' },
  { id: 'workflow', label: 'GitHub Actions', re: /Process completed with exit code|workflow|yaml|annotation/i, advice: 'Открой аннотации упавшего шага: часто это путь или версия экшена.' }
]);

export function classifyError(text) {
  const src = String(text || '');
  for (const kind of ERROR_KINDS) {
    if (kind.re.test(src)) return { id: kind.id, label: kind.label, advice: kind.advice };
  }
  return { id: 'unknown', label: 'Не классифицировано', advice: 'Нужен полный текст ошибки и файл, в котором она возникла.' };
}

export function extractMentionedPaths(text, knownPaths = []) {
  const src = String(text || '');
  const hits = new Set();
  const inline = /([A-Za-z0-9_@.\-/]+\.(?:js|mjs|cjs|jsx|ts|tsx|css|html|json|md|ya?ml|gradle|xml|java|kt))/g;
  let match = inline.exec(src);
  while (match) {
    const path = normalizeRepoPath(String(match[1]).replace(/^[("'`]+|[)"'`]+$/g, ''));
    if (path && isCodePath(path) && !isBinaryPath(path)) hits.add(path);
    match = inline.exec(src);
  }
  for (const known of knownPaths || []) {
    const path = normalizeRepoPath(known);
    if (!path || !isCodePath(path)) continue;
    const base = path.split('/').pop();
    if (!base || base.length < 4) continue;
    if (src.includes(path) || src.includes(base)) hits.add(path);
  }
  return Array.from(hits);
}

export async function attachFilesForError({ gh, errorText = '', knownPaths = [], maxFiles = DOCTOR_DEFAULTS.maxFiles } = {}) {
  if (!gh) throw new Error('attachFilesForError: нужен GitHub-клиент');
  const hits = extractMentionedPaths(errorText, knownPaths).slice(0, Math.max(1, maxFiles));
  const files = [];
  for (const path of hits) {
    const file = await gh.getFile(path).catch(() => null);
    if (file && typeof file.content === 'string' && file.content.length) {
      files.push({ path, content: file.content, sha: file.sha || null });
    }
  }
  return { hits, files };
}

export async function collectGithubEvidence({ gh, runId = null } = {}) {
  if (!gh) throw new Error('collectGithubEvidence: нужен GitHub-клиент');
  const evidence = {
    runId: null, run: null, diagnostics: null, workflow: [], code: [],
    memory: {}, paths: [], notes: [], logText: '', collectedAt: now()
  };

  const paths = await gh.listAllPaths().catch(() => []);
  evidence.paths = Array.isArray(paths) ? paths : [];

  const workflowPaths = evidence.paths.filter((path) => /^\.github\/workflows\/.+\.ya?ml$/i.test(path)).slice(0, 3);
  for (const path of workflowPaths) {
    const file = await gh.getFile(path).catch(() => null);
    if (file) evidence.workflow.push({ path, content: String(file.content || '').slice(0, 6000) });
  }

  const memory = await gh.getMemoryFiles().catch(() => ({ files: {} }));
  evidence.memory = (memory && memory.files) || {};
  if (memory && Array.isArray(memory.missing) && memory.missing.length) {
    evidence.notes.push('Нет файлов памяти: ' + memory.missing.join(', '));
  }

  const pkg = await gh.getFile('package.json').catch(() => null);
  if (pkg) evidence.code.push({ path: 'package.json', content: String(pkg.content || '').slice(0, 4000) });

  let run = null;
  if (runId) run = await gh.getRun(runId).catch(() => null);
  if (!run) {
    const runs = await gh.listRuns({ perPage: 8 }).catch(() => []);
    const failed = (runs || []).find((item) => item.status === 'completed' && item.conclusion && item.conclusion !== 'success');
    run = failed || (runs && runs[0]) || null;
  }

  if (!run) {
    evidence.notes.push('Запуски Actions не найдены — работаем по ручной ошибке.');
    return evidence;
  }

  evidence.run = run;
  evidence.runId = run.id || null;
  evidence.diagnostics = await gh.collectDiagnostics(run.id).catch(() => null);

  const logs = await gh.downloadRunLogs(run.id).catch(() => null);
  if (logs) {
    if (logs.zip) evidence.notes.push('Логи пришли ZIP-архивом — опирайся на аннотации упавших шагов.');
    else if (logs.text) evidence.logText = String(logs.text).slice(0, DOCTOR_DEFAULTS.maxLogChars);
    else if (logs.reason) evidence.notes.push('Логи недоступны: ' + logs.reason);
  }
  if (evidence.diagnostics && evidence.diagnostics.summary) evidence.notes.push(evidence.diagnostics.summary);
  return evidence;
}

export function buildErrorQuery(evidence) {
  if (!evidence) return '';
  const parts = [];
  if (evidence.run) {
    parts.push(`Запуск «${evidence.run.name}» #${evidence.run.attempt} — ${evidence.run.conclusion || evidence.run.status}, ветка ${evidence.run.branch}`);
  }
  const diag = evidence.diagnostics;
  if (diag) {
    for (const step of diag.failedSteps || []) parts.push(`Шаг «${step.job} / ${step.step}»: ${step.conclusion}`);
    for (const ann of diag.annotations || []) {
      parts.push(`${ann.level || 'error'} ${ann.path || ''}:${ann.line || 0} — ${ann.title || ''} ${ann.message || ''}`.trim());
    }
  }
  if (evidence.logText) parts.push('Логи (фрагмент):\n' + evidence.logText);
  return parts.join('\n').slice(0, DOCTOR_DEFAULTS.maxErrorChars);
}

export function buildDoctorPrompt({ errorText = '', kind = null, files = [], workflow = [], memory = {}, project = {}, evidence = null } = {}) {
  const kindInfo = kind || classifyError(errorText);
  const system = [
    'Ты — Доктор проекта DualForge AI: диагност и ремонтник автономной мобильной студии.',
    'ЗАДАЧА: найти настоящую причину ошибки в реальных файлах и вылечить её одним патчем.',
    'ПРАВИЛА:',
    '1. Первая строка ответа — сообщение коммита на русском, до 72 символов, без слова update.',
    '2. Затем раздел «Что сломалось и почему» — 2–4 предложения простым языком.',
    `3. Затем исправленные файлы: строка ${FILE_FENCE} с языком и путём, например ${FILE_FENCE}js:app.js, код, закрывающая строка.`,
    '4. В блоке — файл ЦЕЛИКОМ, без заглушек, без «...», без TODO и без пояснений внутри кода.',
    '5. Не меняй экспортируемые имена модулей и не переписывай файлы, не связанные с ошибкой.',
    '6. Если причина вне кода (ключи, права, workflow, JDK) — верни исправленный yml или точный список действий.',
    '7. Не удаляй функциональность, чтобы «спрятать» ошибку.'
  ].join('\n');

  const workflowBlocks = (workflow || [])
    .map((item) => `ФАЙЛ ${item.path}:\n${FILE_FENCE}yaml:${item.path}\n${String(item.content || '').slice(0, 4000)}\n${FILE_FENCE}`)
    .join('\n\n');

  const fileBlocks = (files || [])
    .filter((file) => file && file.path && typeof file.content === 'string')
    .map((file) => {
      const lang = String(file.path).split('.').pop() || 'text';
      return `ФАЙЛ ${file.path}:\n${FILE_FENCE}${lang}:${file.path}\n${file.content}\n${FILE_FENCE}`;
    })
    .join('\n\n');

  const memoryBits = [];
  if (memory && memory['ARCHITECTURE.md']) memoryBits.push('ARCHITECTURE.md:\n' + String(memory['ARCHITECTURE.md']).slice(0, 5000));
  if (memory && memory['.ai-rules.md']) memoryBits.push('.ai-rules.md:\n' + String(memory['.ai-rules.md']).slice(0, 2000));
  if (memory && memory['DEVLOG.md']) memoryBits.push('DEVLOG.md (хвост):\n' + String(memory['DEVLOG.md']).slice(-2500));

  const prompt = [
    `ПРОЕКТ: ${project.name || 'DualForge AI'} · ${project.repoOwner || '—'}/${project.repoName || '—'} · ветка ${project.branch || 'main'}`,
    `ТИП ОШИБКИ: ${kindInfo.label} · стратегия лечения: ${project.strategy || 'fix'}`,
    evidence && evidence.run ? `ЗАПУСК: ${evidence.run.name} #${evidence.run.attempt} — ${evidence.run.conclusion || evidence.run.status}` : '',
    evidence && evidence.notes && evidence.notes.length ? 'ЗАМЕТКИ СБОРА: ' + evidence.notes.join(' | ') : '',
    'ТЕКСТ ОШИБКИ:\n' + (String(errorText || '').slice(0, DOCTOR_DEFAULTS.maxErrorChars) || '(не указан)'),
    workflowBlocks,
    memoryBits.join('\n\n'),
    fileBlocks,
    `ВЫДАЙ: сообщение коммита, диагноз и исправленные файлы в формате ${FILE_FENCE}lang:path.`
  ].filter(Boolean).join('\n\n');

  return { system, prompt, kind: kindInfo };
}

export function createDoctor(deps = {}) {
  const { gh = null, ai = null, project = {}, onEvent = () => {}, defaults = {} } = deps;
  const cfg = { ...DOCTOR_DEFAULTS, ...(defaults || {}), guard: { ...DOCTOR_DEFAULTS.guard, ...((defaults && defaults.guard) || {}) } };

  const state = {
    phase: 'idle', busy: false, errorText: '', kind: classifyError(''),
    strategy: cfg.strategy, attempts: 0, softLimit: cfg.softLimit,
    evidence: null, files: [], mentioned: [],
    diagnosis: null, parsed: null, patch: [], guard: null, commit: null,
    log: [], updatedAt: now()
  };

  function snapshot() {
    return {
      phase: state.phase, busy: state.busy, errorText: state.errorText, kind: state.kind,
      strategy: state.strategy, attempts: state.attempts, softLimit: state.softLimit,
      evidence: state.evidence, files: state.files.map((f) => ({ path: f.path, lines: f.content.split('\n').length })),
      diagnosis: state.diagnosis, patch: state.patch.map((f) => f.path), guard: state.guard,
      commit: state.commit, notes: state.evidence ? state.evidence.notes.slice() : [],
      log: state.log.slice(-12), updatedAt: state.updatedAt
    };
  }

  function emit(type, payload = {}) {
    state.updatedAt = now();
    state.log.push({ type, at: state.updatedAt, note: payload.note || '' });
    if (state.log.length > 60) state.log.shift();
    onEvent(type, { ...payload, state: snapshot() });
  }

  const requireGh = () => { if (!gh) throw new Error('Доктор: GitHub-клиент не подключён'); return gh; };
  const requireAi = () => { if (!ai) throw new Error('Доктор: AI-клиент не подключён'); return ai; };

  function resetAttempts(reason = 'reset') {
    state.attempts = 0;
    emit('doctor:attempts-reset', { note: reason });
    return state.attempts;
  }

  function setStrategy(strategy) {
    const next = String(strategy || 'fix');
    if (next === state.strategy) return state.strategy;
    state.strategy = next;
    state.patch = [];
    state.guard = null;
    state.diagnosis = null;
    resetAttempts('strategy-changed');
    return state.strategy;
  }

  function setError(text) {
    state.errorText = String(text || '').slice(0, cfg.maxErrorChars);
    state.kind = classifyError(state.errorText);
    state.diagnosis = null;
    state.patch = [];
    state.guard = null;
    resetAttempts('manual-error');
    return state.kind;
  }

  async function attachFiles() {
    const client = requireGh();
    const knownPaths = state.evidence && state.evidence.paths.length
      ? state.evidence.paths
      : await client.listAllPaths().catch(() => []);
    const attached = await attachFilesForError({ gh: client, errorText: state.errorText, knownPaths, maxFiles: cfg.maxFiles });
    state.files = attached.files;
    state.mentioned = attached.hits;
    emit('doctor:files', { note: attached.hits.join(', ') });
    return attached;
  }

  async function checkBuilds(options = {}) {
    const client = requireGh();
    state.busy = true;
    state.phase = 'collecting';
    emit('doctor:collecting');
    try {
      const evidence = await collectGithubEvidence({ gh: client, runId: options.runId || null });
      state.evidence = evidence;
      const query = buildErrorQuery(evidence);
      if (query && !state.errorText) {
        state.errorText = query.slice(0, cfg.maxErrorChars);
        state.kind = classifyError(state.errorText);
      }
      state.phase = 'evidence';
      emit('doctor:evidence', { note: evidence.notes.join(' | ') });
      return evidence;
    } catch (error) {
      state.phase = 'error';
      emit('doctor:failed', { note: String((error && error.message) || error) });
      throw error;
    } finally {
      state.busy = false;
    }
  }

  async function diagnose() {
    const aiClient = requireAi();
    if (!state.errorText) throw new Error('Доктор: сначала вставь текст ошибки или проверь сборки GitHub');
    if (!state.files.length) await attachFiles().catch(() => null);

    state.busy = true;
    state.phase = 'diagnosing';
    emit('doctor:diagnosing');
    try {
      const built = buildDoctorPrompt({
        errorText: state.errorText,
        kind: state.kind,
        files: state.files,
        workflow: state.evidence ? state.evidence.workflow : [],
        memory: state.evidence ? state.evidence.memory : {},
        project: { ...project, strategy: state.strategy },
        evidence: state.evidence
      });

      const answer = await aiClient.chat({
        role: cfg.role,
        directMode: false,
        model: project.model || undefined,
        history: [],
        prompt: built.prompt,
        systemExtra: built.system,
        memory: state.evidence ? state.evidence.memory : {},
        files: {},
        fileList: state.evidence ? state.evidence.paths : []
      });

      const parsed = parseResponse(answer.text);
      const previous = {};
      for (const file of state.files) previous[file.path] = file.content;
      const guard = evaluateFiles(parsed.files, previous, cfg.guard);

      state.parsed = parsed;
      state.patch = parsed.files;
      state.guard = guard;
      state.diagnosis = {
        text: answer.text,
        summary: parsed.summary,
        commitMessage: parsed.commitMessage,
        usage: answer.usage,
        costRub: answer.costRub || 0
      };
      state.phase = 'diagnosed';
      state.attempts += 1;
      emit('doctor:diagnosed', { note: formatGuardReport(guard) });
      if (state.attempts >= state.softLimit) {
        emit('doctor:soft-limit', { note: 'Много попыток на одной стратегии — смени стратегию или сбрось счётчик.' });
      }
      return { diagnosis: state.diagnosis, files: state.patch, guard };
    } catch (error) {
      state.phase = 'error';
      emit('doctor:failed', { note: String((error && error.message) || error) });
      throw error;
    } finally {
      state.busy = false;
    }
  }

  async function heal(options = {}) {
    const client = requireGh();
    if (!state.patch.length) throw new Error('Доктор: нет патча — сначала выполни диагноз');
    const decision = options.decision || null;

    if (state.guard && state.guard.status === 'warn' && !decision) {
      emit('doctor:guard', { note: formatGuardReport(state.guard) });
      return { applied: false, needsConfirmation: true, guard: state.guard, files: state.patch.map((f) => f.path) };
    }
    if (decision === 'restore') return reject('restore-requested');

    state.busy = true;
    state.phase = 'healing';
    emit('doctor:healing');
    try {
      const entries = state.patch
        .filter((file) => file && file.path)
        .map((file) => ({ path: normalizeRepoPath(file.path), content: file.content }));
      const message = state.diagnosis && state.diagnosis.commitMessage
        ? state.diagnosis.commitMessage
        : 'DualForge: лечение ошибки';
      const commit = await client.commitEntries(entries, message);
      state.commit = commit;
      state.phase = 'healed';

      if (project.id && state.diagnosis && state.diagnosis.costRub) {
        const usage = state.diagnosis.usage || {};
        await accountUsage(project.id, {
          rub: state.diagnosis.costRub,
          kind: 'doctor',
          requests: 1,
          tokensIn: usage.prompt_tokens || 0,
          tokensOut: usage.completion_tokens || 0
        }).catch(() => null);
      }

      resetAttempts('healed');
      emit('doctor:healed', { note: message });
      return { applied: true, commit, files: entries.map((entry) => entry.path) };
    } catch (error) {
      state.phase = 'error';
      emit('doctor:failed', { note: String((error && error.message) || error) });
      throw error;
    } finally {
      state.busy = false;
    }
  }

  function reject(reason = 'user-rejected') {
    state.patch = [];
    state.guard = null;
    state.diagnosis = null;
    state.phase = 'idle';
    resetAttempts(reason);
    emit('doctor:rejected', { note: reason });
    return { applied: false, reason };
  }

  return {
    state,
    getState: snapshot,
    setError,
    setStrategy,
    resetAttempts,
    reject,
    attachFiles,
    checkBuilds,
    diagnose,
    heal,
    formatReport: () => formatDoctorReport(snapshot())
  };
}

export function formatDoctorReport(state) {
  const s = state || {};
  const lines = ['=== Доктор DualForge AI ==='];
  lines.push(`Фаза: ${s.phase || 'idle'} · попыток на стратегии: ${s.attempts || 0} из ${s.softLimit || DOCTOR_DEFAULTS.softLimit}`);
  if (s.kind) lines.push(`Тип ошибки: ${s.kind.label} — ${s.kind.advice}`);
  if (s.notes && s.notes.length) lines.push('Заметки сбора:\n- ' + s.notes.join('\n- '));
  if (s.diagnosis) lines.push(`Диагноз: ${s.diagnosis.summary || '(сводка пуста)'}`);
  if (s.patch && s.patch.length) lines.push('Патч: ' + s.patch.join(', '));
  if (s.guard && s.guard.status === 'warn') lines.push(formatGuardReport(s.guard));
  if (s.commit) lines.push(`Коммит: ${s.commit.mode || 'commit'} · файлов ${(s.commit.files || []).length}`);
  return lines.join('\n');
}

export function renderDoctor(root, doctor, options = {}) {
  if (!root) throw new Error('renderDoctor: нужен корневой элемент');
  const { onNotice = () => () => {} } = options;
  const notify = typeof onNotice === 'function' ? onNotice : () => {};
  const esc = (value) => String(value == null ? '' : value)
    .replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));

  const draw = () => {
    const s = doctor.getState();
    const filesLine = s.files.length
      ? '<div class="doctor__files">Файлы: ' + s.files.map((f) => '<code>' + esc(f.path) + '</code>').join(' ') + '</div>'
      : '';
    const notes = s.notes && s.notes.length
      ? '<ul class="doctor__notes">' + s.notes.map((n) => '<li>' + esc(n) + '</li>').join('') + '</ul>'
      : '';
    const diagnosis = s.diagnosis
      ? '<article class="doctor__diagnosis"><h3>Что сломалось и почему</h3><pre>' + esc(s.diagnosis.summary || s.diagnosis.text.slice(0, 1200)) + '</pre></article>'
      : '';
    const guard = s.guard && s.guard.status === 'warn'
      ? '<div class="doctor__guard"><p>' + esc(formatGuardReport(s.guard)) + '</p><div class="doctor__row">'
        + '<button class="ghost-btn" type="button" data-act="confirm">Подтвердить сокращение (рефакторинг)</button>'
        + '<button class="ghost-btn" type="button" data-act="restore">Вернуть полный код без сокращений</button></div></div>'
      : '';
    const patch = s.patch.length
      ? '<div class="doctor__patch">Патч: ' + s.patch.map((p) => '<code>' + esc(p) + '</code>').join(' ') + '</div>'
        + '<button class="send-btn" type="button" data-act="heal">Применить лечение и запушить в GitHub</button>'
      : '';
    const done = s.commit
      ? '<div class="doctor__done">Запушено: ' + esc(s.commit.mode || 'commit') + ' · файлов ' + esc((s.commit.files || []).length) + '</div>'
      : '';

    root.innerHTML = '<section class="doctor">'
      + '<header class="doctor__head"><h2 class="doctor__title">Доктор</h2>'
      + '<span class="doctor__badge">' + esc(s.phase) + '</span></header>'
      + '<p class="doctor__hint">Лечим ошибки прямо в приложении: улики из GitHub Actions, ручной текст с телефона и готовый патч.</p>'
      + '<div class="doctor__row">'
      + '<button class="ghost-btn" type="button" data-act="check">Проверить сборки GitHub</button>'
      + '<button class="ghost-btn" type="button" data-act="reset">Сбросить счётчик (' + esc(s.attempts) + ')</button>'
      + '</div>'
      + '<label class="doctor__label" for="doctorError">Текст ошибки (браузер или красный баннер APK)</label>'
      + '<textarea id="doctorError" class="doctor__textarea" rows="5" placeholder="TypeError: Cannot read properties of undefined">' + esc(s.errorText) + '</textarea>'
      + '<div class="doctor__row">'
      + '<button class="ghost-btn" type="button" data-act="attach">Подтянуть файлы по ошибке</button>'
      + '<button class="send-btn" type="button" data-act="diagnose">Диагноз</button>'
      + '</div>'
      + '<div class="doctor__kind">Тип: <b>' + esc(s.kind.label) + '</b> · ' + esc(s.kind.advice) + '</div>'
      + filesLine + notes + diagnosis + guard + patch + done
      + '</section>';
  };

  root.addEventListener('click', async (event) => {
    const target = event.target;
    const btn = target && target.closest ? target.closest('[data-act]') : null;
    if (!btn) return;
    const act = btn.getAttribute('data-act');
    btn.disabled = true;
    try {
      if (act === 'check') await doctor.checkBuilds();
      else if (act === 'attach') await doctor.attachFiles();
      else if (act === 'diagnose') await doctor.diagnose();
      else if (act === 'heal') await doctor.heal();
      else if (act === 'confirm') await doctor.heal({ decision: 'confirm' });
      else if (act === 'restore') doctor.reject('restore-requested');
      else if (act === 'reset') doctor.resetAttempts('manual-reset');
    } catch (error) {
      notify(String((error && error.message) || error), 'error');
    } finally {
      btn.disabled = false;
      draw();
    }
  });

  root.addEventListener('change', (event) => {
    if (event.target && event.target.id === 'doctorError') {
      doctor.setError(event.target.value);
      draw();
    }
  });

  draw();
  return { redraw: draw, doctor };
}
