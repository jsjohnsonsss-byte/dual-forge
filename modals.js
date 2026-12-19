/**
 * DualForge AI — modals.js
 * Менеджер файлов репозитория: дерево, Sync, чтение и правка, новый файл,
 * массовое удаление, сброс до чистого листа. Плюс шторка «Память проекта 🧠» и снапшоты.
 */

import { now, listSnapshots, getSnapshot } from './db.js';
import { MEMORY_FILES, normalizeRepoPath, isCodePath, isBinaryPath } from './github.js';
import { countLines } from './parser.js';

export const CLEAN_SEEDS = Object.freeze({
  'ARCHITECTURE.md': '# ARCHITECTURE.md\n\n## Назначение\n\nКарта модулей проекта DualForge AI. Текстовые описания модулей сохраняются вручную.\n\n## Дерево файлов\n\n<!-- DF:TREE:START -->\n- (пока нет файлов)\n<!-- DF:TREE:END -->\n',
  'DEVLOG.md': '# DEVLOG.md\n\n## Журнал разработки\n\n- Проект инициализирован чистым листом.\n',
  '.ai-rules.md': '# .ai-rules.md\n\n- Модули ES6+ по 150–300 строк, без гигантских файлов.\n- Каждый файл выдаётся целиком, без заглушек.\n- Экспортируемые имена модулей не меняются.\n'
});

const escapeHtml = (value) => String(value == null ? '' : value)
  .replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));

function resolveUi(ui) {
  const found = ui || (typeof window !== 'undefined' ? window.DFUI : null);
  if (!found || typeof found.openModal !== 'function') throw new Error('modals: UI-шелл недоступен');
  return found;
}

export function confirmDialog(ui, options = {}) {
  const shell = resolveUi(ui);
  const { title = 'Подтверждение', text = '', okLabel = 'Подтвердить', danger = false } = options;
  return new Promise((resolve) => {
    let answered = false;
    shell.openModal(title, '<p class="modal-text">' + escapeHtml(text) + '</p>', [
      { label: 'Отмена', close: true, onClick: () => { answered = true; resolve(false); } },
      { label: okLabel, primary: !danger, close: true, onClick: () => { answered = true; resolve(true); } }
    ]);
    const root = document.getElementById('modalRoot');
    if (root && !root.__dfConfirmBound) {
      root.__dfConfirmBound = true;
      root.addEventListener('click', (event) => {
        if (event.target && event.target.hasAttribute && event.target.hasAttribute('data-modal-close') && !answered) {
          resolve(false);
        }
      });
    }
  });
}

export function createModals(deps = {}) {
  const { gh = null, project = {}, ui = null, onNotice = () => {}, onAfterChange = () => {} } = deps;
  const shell = ui;
  const state = { files: [], selection: new Set(), loading: false, filter: '', updatedAt: 0 };

  function requireGh() {
    if (!gh) throw new Error('modals: GitHub не подключён — добавь токен в разделе «Ключи»');
    return gh;
  }

  const getState = () => ({
    files: state.files.map((file) => ({ ...file, selected: state.selection.has(file.path) })),
    loading: state.loading, filter: state.filter, selected: Array.from(state.selection), updatedAt: state.updatedAt
  });

  async function sync() {
    const client = requireGh();
    state.loading = true;
    try {
      const tree = await client.listTree();
      state.files = (tree || [])
        .filter((node) => node && node.path && !isBinaryPath(node.path))
        .map((node) => ({
          path: node.path,
          size: Number(node.size) || 0,
          ext: String(node.path).split('.').pop().toLowerCase(),
          code: isCodePath(node.path),
          memory: MEMORY_FILES.includes(node.path)
        }))
        .sort((a, b) => a.path.localeCompare(b.path));
      state.selection = new Set(Array.from(state.selection).filter((path) => state.files.some((f) => f.path === path)));
      state.updatedAt = now();
      return state.files;
    } finally {
      state.loading = false;
      onAfterChange('sync');
    }
  }

  function toggleSelect(path, on = null) {
    const target = normalizeRepoPath(path);
    if (!target) return [];
    const next = on === null ? !state.selection.has(target) : Boolean(on);
    if (next) state.selection.add(target); else state.selection.delete(target);
    return Array.from(state.selection);
  }

  function selectAll(on = true) {
    state.selection = on ? new Set(state.files.filter((file) => file.code).map((file) => file.path)) : new Set();
    return Array.from(state.selection);
  }

  function setFilter(text) {
    state.filter = String(text || '');
    return state.filter;
  }

  async function openFile(path) {
    const client = requireGh();
    const target = normalizeRepoPath(path);
    const file = await client.getFile(target);
    if (!file) throw new Error('Файл не найден: ' + target);
    const body = '<div class="file-meta">' + escapeHtml(target) + ' · ' + escapeHtml(countLines(file.content)) + ' стр.</div>'
      + '<textarea id="fileEditor" class="doctor__textarea" rows="16" spellcheck="false">' + escapeHtml(file.content) + '</textarea>'
      + '<label class="pult-row__label">Сообщение коммита</label>'
      + '<input id="fileMessage" type="text" value="DualForge: обновлён ' + escapeHtml(target) + '">';
    resolveUi(shell).openModal(target, body, [
      { label: 'Отмена', close: true },
      {
        label: 'Сохранить в GitHub', primary: true, close: false,
        onClick: async () => {
          const editor = document.getElementById('fileEditor');
          const messageInput = document.getElementById('fileMessage');
          const content = editor ? editor.value : '';
          const message = messageInput && messageInput.value ? messageInput.value : 'DualForge: обновлён ' + target;
          await commitFiles([{ path: target, content }], message);
          resolveUi(shell).closeModal();
        }
      }
    ]);
    return file;
  }

  async function createFile(options = {}) {
    const body = '<label class="pult-row__label">Путь нового файла</label>'
      + '<input id="newFilePath" type="text" spellcheck="false" placeholder="js/new-module.js">'
      + '<label class="pult-row__label">Содержимое</label>'
      + '<textarea id="newFileBody" class="doctor__textarea" rows="12" spellcheck="false" placeholder="export const ping = () => true;"></textarea>';
    resolveUi(shell).openModal('Новый файл', body, [
      { label: 'Отмена', close: true },
      {
        label: 'Создать и запушить', primary: true, close: false,
        onClick: async () => {
          const pathInput = document.getElementById('newFilePath');
          const bodyInput = document.getElementById('newFileBody');
          const path = normalizeRepoPath(pathInput ? pathInput.value : '');
          if (!path) throw new Error('Не указан путь файла');
          await commitFiles([{ path, content: bodyInput ? bodyInput.value : '' }], 'DualForge: создан ' + path);
          resolveUi(shell).closeModal();
        }
      }
    ]);
    return options;
  }

  async function commitFiles(entries, message) {
    const client = requireGh();
    const result = await client.commitEntries(entries, message || 'DualForge: обновление файлов');
    onNotice('Запушено: ' + (entries || []).map((entry) => entry.path).join(', '));
    await sync().catch(() => null);
    onAfterChange('commit');
    return result;
  }

  async function deleteSelected(message = '') {
    const paths = Array.from(state.selection);
    if (!paths.length) throw new Error('Ничего не выбрано');
    const ok = await confirmDialog(shell, {
      title: 'Удалить выбранные файлы',
      text: 'Будет удалено файлов: ' + paths.length + '. Один атомарный коммит, откат доступен через снапшоты.',
      okLabel: 'Удалить', danger: true
    });
    if (!ok) return { deleted: [], canceled: true };
    const result = await requireGh().deleteMultipleFiles(paths, message || 'DualForge: удаление файлов (' + paths.length + ')');
    state.selection = new Set();
    onNotice('Удалено: ' + paths.length);
    await sync().catch(() => null);
    onAfterChange('delete');
    return { deleted: paths, result };
  }

  async function resetProject() {
    requireGh();
    const ok = await confirmDialog(shell, {
      title: 'Сбросить проект до нуля',
      text: 'Весь код в репозитории будет заменён чистыми ARCHITECTURE.md, DEVLOG.md и .ai-rules.md. Действие необратимо — сделай снапшот.',
      okLabel: 'Очистить репозиторий', danger: true
    });
    if (!ok) return { applied: false, canceled: true };
    const result = await requireGh().resetProjectToClean(CLEAN_SEEDS, 'DualForge: сброс репозитория к чистому листу');
    state.selection = new Set();
    onNotice('Репозиторий сброшен к чистому листу');
    await sync().catch(() => null);
    onAfterChange('reset');
    return { applied: true, result };
  }

  async function openMemory() {
    const client = requireGh();
    const memory = await client.getMemoryFiles();
    const body = MEMORY_FILES.map((path) => {
      const content = memory.files[path] || '';
      const missing = memory.missing.includes(path) ? ' · нет в репозитории' : '';
      return '<div class="memory-block"><div class="file-meta">' + escapeHtml(path) + missing + '</div>'
        + '<textarea class="doctor__textarea" rows="8" data-memory="' + escapeHtml(path) + '" spellcheck="false">'
        + escapeHtml(content) + '</textarea></div>';
    }).join('');
    resolveUi(shell).openModal('Память проекта 🧠', body, [
      { label: 'Отмена', close: true },
      {
        label: 'Сохранить память', primary: true, close: false,
        onClick: async () => {
          const entries = [];
          for (const path of MEMORY_FILES) {
            const area = document.querySelector('[data-memory="' + path + '"]');
            if (area && area.value !== (memory.files[path] || '')) entries.push({ path, content: area.value });
          }
          if (!entries.length) { resolveUi(shell).closeModal(); onNotice('Изменений нет'); return; }
          await commitFiles(entries, 'DualForge: обновлена память проекта');
          resolveUi(shell).closeModal();
        }
      }
    ]);
    return memory;
  }

  async function openSnapshots(onRollback = null) {
    if (!project || !project.id) throw new Error('modals: проект не выбран');
    const snapshots = await listSnapshots(project.id, 50);
    if (!snapshots.length) {
      resolveUi(shell).openModal('История версий', '<p class="modal-text">Снапшотов пока нет — они создаются перед коммитами.</p>', [
        { label: 'Закрыть', close: true }
      ]);
      return [];
    }
    const body = '<div class="snap-list">' + snapshots.map((snap, index) =>
      '<div class="snap-row" data-snap="' + escapeHtml(snap.id) + '">'
      + '<span>' + escapeHtml(new Date(snap.createdAt).toLocaleString('ru-RU')) + ' · ' + escapeHtml(snap.label || ('версия ' + (index + 1)))
      + ' · файлов ' + escapeHtml(snap.fileCount || Object.keys(snap.files || {}).length) + '</span>'
      + (typeof onRollback === 'function' ? '<button class="ghost-btn" type="button" data-rollback="' + escapeHtml(snap.id) + '">Откатить</button>' : '')
      + '</div>'
    ).join('') + '</div>';

    resolveUi(shell).openModal('История версий', body, [{ label: 'Закрыть', close: true }]);

    const root = document.getElementById('modalBody');
    if (root && !root.__dfSnapBound) {
      root.__dfSnapBound = true;
      root.addEventListener('click', async (event) => {
        const btn = event.target && event.target.closest ? event.target.closest('[data-rollback]') : null;
        if (!btn || typeof onRollback !== 'function') return;
        btn.disabled = true;
        try {
          await onRollback(btn.getAttribute('data-rollback'));
          onNotice('Коммит откатан');
        } catch (error) {
          onNotice(String((error && error.message) || error), 'error');
        } finally {
          btn.disabled = false;
        }
      });
    }
    return snapshots;
  }

  async function restoreSnapshot(snapshotId) {
    const snap = await getSnapshot(snapshotId);
    if (!snap) throw new Error('Снапшот не найден');
    const entries = Object.entries(snap.files || {}).map(([path, content]) => ({ path, content }));
    if (!entries.length) throw new Error('Снапшот пуст');
    return commitFiles(entries, 'DualForge: восстановлен снапшот ' + (snap.label || snap.id));
  }

  return {
    state, getState, sync, toggleSelect, selectAll, setFilter,
    openFile, createFile, commitFiles, deleteSelected, resetProject,
    openMemory, openSnapshots, restoreSnapshot
  };
}

export function renderFilesView(root, modals) {
  if (!root) throw new Error('renderFilesView: нужен корневой элемент');

  const draw = () => {
    const state = modals.getState();
    const needle = state.filter.toLowerCase();
    const files = state.files.filter((file) => !needle || file.path.toLowerCase().includes(needle));
    const rows = files.length
      ? files.map((file) => '<div class="file-row' + (file.selected ? ' is-selected' : '') + '">'
        + '<label class="file-row__check"><input type="checkbox" data-select="' + escapeHtml(file.path) + '"' + (file.selected ? ' checked' : '') + '></label>'
        + '<button class="file-row__open" type="button" data-open="' + escapeHtml(file.path) + '">'
        + '<code>' + escapeHtml(file.path) + '</code>'
        + '<span class="file-row__meta">' + escapeHtml(file.size) + ' Б' + (file.memory ? ' · память' : '') + '</span>'
        + '</button></div>').join('')
      : '<div class="feed-note">Файлы не загружены. Нажми «Sync» — дерево придёт из GitHub.</div>';

    root.innerHTML = '<section class="files-view">'
      + '<header class="files-view__head"><h2>Файлы</h2>'
      + '<span class="files-view__badge">' + (state.loading ? 'синхронизация…' : state.files.length + ' файлов') + '</span></header>'
      + '<div class="files-view__row">'
      + '<button class="ghost-btn" type="button" data-act="sync">Sync</button>'
      + '<button class="ghost-btn" type="button" data-act="new">+ Новый файл</button>'
      + '<button class="ghost-btn" type="button" data-act="memory">🧠 Память</button>'
      + '<button class="ghost-btn" type="button" data-act="snapshots">🕓 Версии</button>'
      + '</div>'
      + '<div class="files-view__row">'
      + '<input id="filesFilter" type="text" placeholder="фильтр по пути" value="' + escapeHtml(state.filter) + '">'
      + '<button class="ghost-btn" type="button" data-act="select-all">Выбрать всё</button>'
      + '<button class="ghost-btn" type="button" data-act="clear-sel">Снять выбор</button>'
      + '</div>'
      + '<div class="files-view__row">'
      + '<button class="stop-btn" type="button" data-act="delete">Удалить выбранные (' + state.selected.length + ')</button>'
      + '<button class="stop-btn" type="button" data-act="reset">Сбросить проект до нуля</button>'
      + '</div>'
      + '<div class="file-list">' + rows + '</div>'
      + '</section>';
  };

  if (!root.__dfFilesBound) {
    root.__dfFilesBound = true;
    root.addEventListener('click', async (event) => {
      const target = event.target;
      if (!target || !target.closest) return;
      const openBtn = target.closest('[data-open]');
      if (openBtn) {
        try { await modals.openFile(openBtn.getAttribute('data-open')); }
        catch (error) { /* ошибка уже показана баннером */ }
        return;
      }
      const btn = target.closest('[data-act]');
      if (!btn) return;
      btn.disabled = true;
      try {
        const act = btn.getAttribute('data-act');
        if (act === 'sync') await modals.sync();
        else if (act === 'new') await modals.createFile();
        else if (act === 'memory') await modals.openMemory();
        else if (act === 'snapshots') await modals.openSnapshots();
        else if (act === 'select-all') modals.selectAll(true);
        else if (act === 'clear-sel') modals.selectAll(false);
        else if (act === 'delete') await modals.deleteSelected();
        else if (act === 'reset') await modals.resetProject();
      } catch (error) {
        if (typeof window !== 'undefined' && typeof window.DFReportError === 'function') {
          window.DFReportError('files', String((error && error.message) || error), 'modals');
        }
      } finally {
        btn.disabled = false;
        draw();
      }
    });

    root.addEventListener('change', (event) => {
      const select = event.target && event.target.closest ? event.target.closest('[data-select]') : null;
      if (select) {
        modals.toggleSelect(select.getAttribute('data-select'), select.checked);
        draw();
        return;
      }
      if (event.target && event.target.id === 'filesFilter') {
        modals.setFilter(event.target.value);
        draw();
      }
    });

    root.addEventListener('input', (event) => {
      if (event.target && event.target.id === 'filesFilter') {
        modals.setFilter(event.target.value);
        const value = event.target.value;
        draw();
        const input = root.querySelector('#filesFilter');
        if (input) { input.value = value; input.focus(); }
      }
    });
  }

  draw();
  return { redraw: draw, modals };
}
