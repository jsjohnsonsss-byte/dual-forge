/**
 * DualForge AI — parser.js
 * Универсальный разбор ответов: файлы, ТЗ, сообщение коммита, адаптивный Diff Guard.
 * Модуль без зависимостей — используется и в браузере, и в тестах.
 */

export const FILE_FENCE = '`'.repeat(4);
export const OPEN_FENCE_RE = /^\s*(`{3,}|~{3,})(.*)$/;
export const FILE_COMMENT_RE = /^(?:\/\/|#|--|<!--)\s*(?:file|файл|path|путь)\s*[:=]\s*([^\s>]+)/i;
export const TZ_START_RE = /===\s*ТЗ\s*ДЛЯ\s*ТЕХНИКА\s*===/i;

export const GUARD_DEFAULTS = Object.freeze({
  targetMin: 250,
  targetMax: 450,
  warnMax: 650,
  minKeepRatio: 0.55,
  minLinesForReduction: 80,
  highSeverityRatio: 0.35
});

const BINARY_EXT = Object.freeze(['png', 'jpg', 'jpeg', 'gif', 'webp', 'ico', 'bmp', 'svg', 'mp3', 'wav', 'ogg', 'm4a', 'mp4', 'webm', 'zip', 'apk', 'aab', 'jar', 'ttf', 'otf', 'woff', 'woff2', 'pdf']);

export function normalizePath(path) {
  return String(path || '')
    .trim()
    .replace(/^["'`(<]+|["'`)>]+$/g, '')
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+|\/+$/g, '')
    .replace(/\/{2,}/g, '/');
}

export function extOfPath(path) {
  const base = String(path || '').split('/').pop() || '';
  const dot = base.lastIndexOf('.');
  return dot <= 0 ? '' : base.slice(dot + 1).toLowerCase();
}

export function isBinaryLike(path) {
  return BINARY_EXT.includes(extOfPath(path));
}

export function countLines(text) {
  const value = String(text ?? '');
  if (!value) return 0;
  return value.split('\n').length;
}

export function trimTrailingBlank(text) {
  return String(text ?? '').replace(/[ \t]+$/gm, '').replace(/\n{3,}$/, '\n').replace(/^\n+/, '');
}

export function scanFencedBlocks(text) {
  const lines = String(text ?? '').split(/\r?\n/);
  const blocks = [];
  for (let i = 0; i < lines.length; i += 1) {
    const open = OPEN_FENCE_RE.exec(lines[i]);
    if (!open) continue;
    const fenceChar = open[1][0];
    const fenceLen = open[1].length;
    const header = String(open[2] || '').trim();
    const body = [];
    let closed = false;
    let j = i + 1;
    for (; j < lines.length; j += 1) {
      const close = /^\s*(`{3,}|~{3,})\s*$/.exec(lines[j]);
      if (close && close[1][0] === fenceChar && close[1].length >= fenceLen) { closed = true; break; }
      body.push(lines[j]);
    }
    blocks.push({ header, body: body.join('\n'), fence: fenceChar.repeat(fenceLen), closed, startLine: i + 1, endLine: j + 1 });
    i = j;
  }
  return blocks;
}

export function parseFenceHeader(header) {
  const value = String(header || '').trim();
  if (!value) return { lang: '', path: '' };

  const withColon = /^([A-Za-z0-9_+#.-]+)\s*:\s*(\S.*)$/.exec(value);
  if (withColon) return { lang: withColon[1].toLowerCase(), path: normalizePath(withColon[2]) };

  const withSpace = /^([A-Za-z0-9_+#.-]+)\s+(\S+)$/.exec(value);
  if (withSpace) return { lang: withSpace[1].toLowerCase(), path: normalizePath(withSpace[2]) };

  if (/[./]/.test(value) && !/\s/.test(value)) return { lang: '', path: normalizePath(value) };
  return { lang: value.toLowerCase(), path: '' };
}

function blockToFile(block) {
  if (!block || !block.body.trim()) return null;
  const firstLine = (block.body.split('\n')[0] || '').trim();
  const fromComment = FILE_COMMENT_RE.exec(firstLine);
  const parsed = parseFenceHeader(block.header);

  const path = parsed.path || (fromComment ? normalizePath(fromComment[1]) : '');
  if (!path) return null;

  let content = block.body;
  if (fromComment && !parsed.path) content = content.split('\n').slice(1).join('\n');

  return {
    path,
    content: trimTrailingBlank(content),
    lang: parsed.lang || extOfPath(path),
    source: 'fence',
    fence: block.fence,
    lines: countLines(trimTrailingBlank(content))
  };
}

export function scanXmlFiles(text) {
  const out = [];
  const re = /<file\b[^>]*\bpath\s*=\s*"([^"]+)"[^>]*>([\s\S]*?)<\/file>/gi;
  const source = String(text ?? '');
  let match = re.exec(source);
  while (match) {
    const path = normalizePath(match[1]);
    const content = trimTrailingBlank(String(match[2] || '').replace(/^\r?\n/, ''));
    if (path && content) out.push({ path, content, lang: extOfPath(path), source: 'xml', fence: '', lines: countLines(content) });
    match = re.exec(source);
  }
  return out;
}

export function dedupeFiles(files) {
  const map = new Map();
  for (const file of files || []) {
    if (!file || !file.path) continue;
    const path = normalizePath(file.path);
    if (!path) continue;
    map.set(path, { ...file, path });
  }
  return Array.from(map.values());
}

export function extractRequirements(text) {
  const source = String(text ?? '');
  const start = TZ_START_RE.exec(source);
  if (!start) return null;
  const rest = source.slice(start.index + start[0].length);
  const end = rest.search(/\n\s*===\s*[А-ЯЁA-Z][^=\n]{2,60}\s*===\s*\n/);
  const body = (end >= 0 ? rest.slice(0, end) : rest).trim();
  return body ? `=== ТЗ ДЛЯ ТЕХНИКА ===\n${body}` : null;
}

export function extractSummary(text) {
  const source = String(text ?? '');
  const match = /^\s*(`{3,}|~{3,})/m.exec(source);
  const head = (match ? source.slice(0, match.index) : source).trim();
  const lines = head
    .split(/\r?\n/)
    .map((line) => line.replace(/^[#>*\-–—\s]+/, '').replace(/\*\*/g, '').trim())
    .filter(Boolean);
  return lines.slice(0, 8).join('\n').slice(0, 1600);
}

function cleanLine(line) {
  return String(line || '')
    .replace(/^[#>*\-–—\s]+/, '')
    .replace(/\*\*|__|`/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const GENERIC_MESSAGES = /^(update|updates|обновление|обновлено|правки|изменения|changes|fix|fixes|ok|ок|готово|done|файлы|files|итог|summary)$/i;

function clampMessage(text) {
  const value = cleanLine(text).replace(/[.;:!]+$/, '');
  if (!value) return '';
  return value.length > 72 ? `${value.slice(0, 69).trim()}…` : value;
}

export function extractCommitMessage(text, files = [], fallback = '') {
  const source = String(text ?? '');
  const explicit = /(?:^|\n)\s*(?:\*\*)?(?:коммит|commit(?:\s*message)?|сообщение\s+коммита)(?:\*\*)?\s*[:\-—]\s*(.+)/i.exec(source);
  if (explicit) {
    const value = clampMessage(explicit[1]);
    if (value && !GENERIC_MESSAGES.test(value)) return value;
  }

  for (const raw of extractSummary(source).split('\n')) {
    const value = clampMessage(raw);
    if (!value || GENERIC_MESSAGES.test(value)) continue;
    if (/^[\w./-]+\.(js|mjs|css|html|json|md|yml|yaml)$/i.test(value)) continue;
    return value;
  }

  const paths = (files || []).map((file) => (typeof file === 'string' ? file : file && file.path)).filter(Boolean);
  if (fallback) return clampMessage(fallback) || 'DualForge: обновление проекта';
  if (paths.length === 1) return `DualForge: обновлён ${paths[0]}`;
  if (paths.length > 1) return `DualForge: обновлено файлов — ${paths.length}`;
  return 'DualForge: обновление проекта';
}

export function parseResponse(text) {
  const source = String(text ?? '');
  const fromFences = scanFencedBlocks(source).map(blockToFile).filter(Boolean);
  const files = dedupeFiles([...fromFences, ...scanXmlFiles(source)]);
  return {
    text: source,
    files,
    requirements: extractRequirements(source),
    commitMessage: extractCommitMessage(source, files),
    summary: extractSummary(source),
    hasFiles: files.length > 0
  };
}

export function evaluateFiles(files, previous = {}, options = {}) {
  const cfg = { ...GUARD_DEFAULTS, ...(options || {}) };
  const list = Array.isArray(files)
    ? files
    : Object.entries(files || {}).map(([path, content]) => ({ path, content }));

  const issues = [];
  let beforeTotal = 0;
  let afterTotal = 0;
  const details = [];

  for (const item of list) {
    const path = normalizePath(typeof item === 'string' ? item : item && item.path);
    const content = typeof item === 'string' ? '' : String((item && item.content) || '');
    if (!path || isBinaryLike(path)) continue;

    const after = countLines(content);
    const beforeRaw = previous && previous[path];
    const before = typeof beforeRaw === 'string' ? countLines(beforeRaw) : 0;
    beforeTotal += before;
    afterTotal += after;
    details.push({ path, before, after, delta: after - before });

    if (before >= cfg.minLinesForReduction && after > 0) {
      const ratio = after / before;
      if (ratio < cfg.minKeepRatio) {
        issues.push({
          code: 'shrink',
          severity: ratio < cfg.highSeverityRatio ? 'high' : 'medium',
          path,
          message: `Код сокращён на ${Math.round((1 - ratio) * 100)}% (${before} → ${after} строк). Возможна потеря рабочего кода.`
        });
      }
    }

    if (after === 0) {
      issues.push({ code: 'empty', severity: 'high', path, message: 'Файл пришёл пустым — вероятна ошибка генерации.' });
    } else if (after > cfg.warnMax) {
      issues.push({ code: 'oversize', severity: 'high', path, message: `Файл ${after} строк — выше порога оценки ${cfg.warnMax}. Риск обрезки ответа.` });
    } else if (after > cfg.targetMax) {
      issues.push({ code: 'long', severity: 'low', path, message: `Файл ${after} строк — в зоне оценки (${cfg.targetMax}–${cfg.warnMax}), целевой размер ${cfg.targetMin}–${cfg.targetMax}.` });
    } else if (after > 0 && after < Math.floor(cfg.targetMin / 2) && before === 0) {
      issues.push({ code: 'tiny', severity: 'low', path, message: `Новый файл ${after} строк — меньше половины целевого размера.` });
    }
  }

  const reduction = beforeTotal > 0 ? Number((1 - afterTotal / beforeTotal).toFixed(4)) : 0;
  const status = issues.some((issue) => issue.severity !== 'low') ? 'warn' : 'ok';
  const actions = status === 'warn'
    ? [
      { id: 'confirm', label: 'Подтвердить сокращение (рефакторинг)', tone: 'primary' },
      { id: 'restore', label: 'Вернуть полный код без сокращений', tone: 'danger' }
    ]
    : [];

  return {
    status,
    issues,
    warnings: issues,
    reduction,
    totals: { before: beforeTotal, after: afterTotal, files: details.length },
    details,
    actions,
    decision: null
  };
}

export function resolveGuardChoice(choice) {
  if (choice === 'confirm') return { choice: 'confirm', accepted: true, label: 'Подтвердить сокращение (рефакторинг)' };
  if (choice === 'restore') return { choice: 'restore', accepted: false, label: 'Вернуть полный код без сокращений' };
  return { choice: 'restore', accepted: false, label: 'Вернуть полный код без сокращений' };
}

export function createDiffGuard(options = {}) {
  const cfg = { ...GUARD_DEFAULTS, ...(options || {}) };
  return {
    options: cfg,
    evaluate(files, previous = {}) {
      return evaluateFiles(files, previous, cfg);
    },
    resolve: resolveGuardChoice
  };
}

export function formatGuardReport(guard) {
  if (!guard || guard.status !== 'warn') return 'Diff Guard: изменений, требующих подтверждения, нет.';
  const lines = [`Diff Guard: сокращение кода ${Math.round(guard.reduction * 100)}%`];
  for (const issue of guard.issues) lines.push(`• [${issue.severity}] ${issue.path}: ${issue.message}`);
  lines.push('Выбор: «Подтвердить сокращение (рефакторинг)» или «Вернуть полный код без сокращений».');
  return lines.join('\n');
}
