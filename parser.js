/**
 * DualForge AI — parser.js
 * Гарантированный мульти-парсер ответа: находит ВСЕ файлы в одном ответе —
 * блоки с 4 кавычками ````lang:path, с 3 кавычками ```lang:path,
 * комментарий // file: path в первой строке и XML-теги <file path="...">.
 * Плюс извлечение ТЗ, сообщения коммита и адаптивный Diff Guard.
 */

export const FILE_FENCE = '`'.repeat(4);
export const OPEN_FENCE_RE = /^\s*(`{3,}|~{3,})(.*)$/;
export const CLOSE_FENCE_RE = /^\s*(`{3,}|~{3,})\s*$/;
export const FILE_COMMENT_RE = /^(?:\/\/|#|--|<!--|;)\s*(?:file|filename|файл|path|путь)\s*[:=]\s*([^\s>*]+)/i;
export const TZ_START_RE = /===\s*ТЗ\s*ДЛЯ\s*ТЕХНИКА\s*===/i;
export const XML_FILE_RE = /<file\b[^>]*\bpath\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/file>/gi;

export const GUARD_DEFAULTS = Object.freeze({
  targetMin: 250,
  targetMax: 450,
  warnMax: 650,
  minKeepRatio: 0.55,
  minLinesForReduction: 80,
  highSeverityRatio: 0.35
});

const BINARY_EXT = Object.freeze([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'ico', 'bmp', 'svg',
  'mp3', 'wav', 'ogg', 'm4a', 'mp4', 'webm', 'zip', 'apk', 'aab', 'jar',
  'ttf', 'otf', 'woff', 'woff2', 'pdf'
]);

const GENERIC_MESSAGES = /^(update|updates|обновление|обновлено|правки|изменения|changes|fix|fixes|ok|ок|готово|done|файлы|files|итог|summary|ответ|response)$/i;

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

export function looksLikePath(value) {
  const path = String(value || '').trim();
  if (!path || /\s/.test(path)) return false;
  return /[./]/.test(path) && /[A-Za-z0-9_]/.test(path);
}

/**
 * Один проход по тексту: собирает все огороженные блоки, уважая длину забора.
 * Блок с 4 кавычками внутри себя без проблем содержит блоки с 3 кавычками.
 */
export function scanFencedBlocks(text) {
  const lines = String(text ?? '').split(/\r?\n/);
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    const open = OPEN_FENCE_RE.exec(lines[i]);
    if (!open) { i += 1; continue; }
    const fenceChar = open[1][0];
    const fenceLen = open[1].length;
    const header = String(open[2] || '').trim();
    const body = [];
    let closed = false;
    let j = i + 1;
    for (; j < lines.length; j += 1) {
      const close = CLOSE_FENCE_RE.exec(lines[j]);
      if (close && close[1][0] === fenceChar && close[1].length >= fenceLen) { closed = true; break; }
      body.push(lines[j]);
    }
    blocks.push({
      header,
      body: body.join('\n'),
      fence: fenceChar.repeat(fenceLen),
      fenceLen,
      closed,
      startLine: i + 1,
      endLine: closed ? j + 1 : lines.length
    });
    i = closed ? j + 1 : lines.length;
  }
  return blocks;
}

export function parseFenceHeader(header) {
  const value = String(header || '').trim().replace(/^["'`]+|["'`]+$/g, '');
  if (!value) return { lang: '', path: '' };

  const withColon = /^([A-Za-z0-9_+#.-]+)\s*:\s*(\S.*)$/.exec(value);
  if (withColon) return { lang: withColon[1].toLowerCase(), path: normalizePath(withColon[2]) };

  const withEqual = /^([A-Za-z0-9_+#.-]+)\s*=\s*(\S.*)$/.exec(value);
  if (withEqual) return { lang: withEqual[1].toLowerCase(), path: normalizePath(withEqual[2]) };

  const parts = value.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    const candidate = parts[parts.length - 1];
    if (looksLikePath(candidate)) return { lang: parts[0].toLowerCase(), path: normalizePath(candidate) };
  }

  if (looksLikePath(value)) return { lang: '', path: normalizePath(value) };
  return { lang: value.toLowerCase(), path: '' };
}

function findPathInBody(body) {
  const lines = String(body || '').split('\n').slice(0, 4);
  for (const line of lines) {
    const match = FILE_COMMENT_RE.exec(line.trim());
    if (match) return { path: normalizePath(match[1]), line };
  }
  return null;
}

export function blockToFile(block) {
  if (!block) return null;
  const rawBody = String(block.body || '');
  if (!rawBody.trim()) return null;

  const header = parseFenceHeader(block.header);
  let path = header.path;
  let content = rawBody;

  if (!path) {
    const inBody = findPathInBody(rawBody);
    if (inBody) {
      path = inBody.path;
      const lines = rawBody.split('\n');
      const index = lines.findIndex((line) => line.trim() === inBody.line.trim());
      content = index >= 0 ? lines.slice(index + 1).join('\n') : rawBody;
    }
  }

  if (!path || isBinaryLike(path)) return null;

  const clean = trimTrailingBlank(content);
  if (!clean.trim()) return null;

  return {
    path,
    content: clean,
    lang: header.lang || extOfPath(path),
    source: block.fenceLen >= 4 ? 'fence4' : 'fence3',
    fence: block.fence,
    lines: countLines(clean),
    bytes: clean.length
  };
}

export function scanXmlFiles(text) {
  const out = [];
  const source = String(text ?? '');
  XML_FILE_RE.lastIndex = 0;
  let match = XML_FILE_RE.exec(source);
  while (match) {
    const path = normalizePath(match[1]);
    const content = trimTrailingBlank(String(match[2] || '').replace(/^\r?\n/, ''));
    if (path && content.trim() && !isBinaryLike(path)) {
      out.push({ path, content, lang: extOfPath(path), source: 'xml', fence: '', lines: countLines(content), bytes: content.length });
    }
    match = XML_FILE_RE.exec(source);
  }
  return out;
}

export function dedupeFiles(files) {
  const map = new Map();
  for (const file of files || []) {
    if (!file || !file.path) continue;
    const path = normalizePath(file.path);
    if (!path || isBinaryLike(path)) continue;
    const content = trimTrailingBlank(file.content || '');
    if (!content.trim()) continue;
    map.set(path, { ...file, path, content, lines: countLines(content), bytes: content.length });
  }
  return Array.from(map.values());
}

/** Главный вход мульти-парсера: все файлы ответа, без исключений. */
export function scanAllFiles(text) {
  const source = String(text ?? '');
  const fromFences = scanFencedBlocks(source).map(blockToFile).filter(Boolean);
  const fromXml = scanXmlFiles(source);
  return dedupeFiles([...fromFences, ...fromXml]);
}

export function filesSummary(files) {
  const list = Array.isArray(files) ? files.filter(Boolean) : [];
  return {
    count: list.length,
    names: list.map((file) => file.path),
    lines: list.reduce((acc, file) => acc + (Number(file.lines) || countLines(file.content)), 0),
    bytes: list.reduce((acc, file) => acc + (Number(file.bytes) || String(file.content || '').length), 0)
  };
}

export function extractRequirements(text) {
  const source = String(text ?? '');
  const start = TZ_START_RE.exec(source);
  if (!start) return null;
  const rest = source.slice(start.index + start[0].length);
  const end = rest.search(/\n\s*===\s*[А-ЯЁA-Z][^=\n]{2,60}\s*===\s*\n/);
  const body = (end >= 0 ? rest.slice(0, end) : rest).trim();
  return body ? '=== ТЗ ДЛЯ ТЕХНИКА ===\n' + body : null;
}

export function hasRequirements(text) {
  return TZ_START_RE.test(String(text || ''));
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

function clampMessage(text) {
  const value = cleanLine(text).replace(/[.;:!]+$/, '');
  if (!value) return '';
  return value.length > 72 ? value.slice(0, 69).trim() + '…' : value;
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
    if (/^[\w./-]+\.(js|mjs|cjs|css|html|json|md|ya?ml)$/i.test(value)) continue;
    if (value.length < 4) continue;
    return value;
  }

  const paths = (files || []).map((file) => (typeof file === 'string' ? file : file && file.path)).filter(Boolean);
  if (fallback) return clampMessage(fallback) || 'DualForge: обновление проекта';
  if (paths.length === 1) return 'DualForge: обновлён ' + paths[0];
  if (paths.length > 1) return 'DualForge: обновлено файлов — ' + paths.length;
  return 'DualForge: обновление проекта';
}

export function parseResponse(text) {
  const source = String(text ?? '');
  const files = scanAllFiles(source);
  const summary = filesSummary(files);
  return {
    text: source,
    files,
    fileCount: summary.count,
    fileNames: summary.names,
    requirements: extractRequirements(source),
    hasRequirements: hasRequirements(source),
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
          message: 'Код сокращён на ' + Math.round((1 - ratio) * 100) + '% (' + before + ' → ' + after + ' строк).'
        });
      }
    }

    if (after === 0) {
      issues.push({ code: 'empty', severity: 'high', path, message: 'Файл пришёл пустым — вероятна ошибка генерации.' });
    } else if (after > cfg.warnMax) {
      issues.push({ code: 'oversize', severity: 'high', path, message: 'Файл ' + after + ' строк — выше порога оценки ' + cfg.warnMax + '.' });
    } else if (after > cfg.targetMax) {
      issues.push({ code: 'long', severity: 'low', path, message: 'Файл ' + after + ' строк — в зоне оценки.' });
    } else if (after > 0 && after < Math.floor(cfg.targetMin / 2) && before === 0) {
      issues.push({ code: 'tiny', severity: 'low', path, message: 'Новый файл ' + after + ' строк — меньше половины целевого размера.' });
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
  const lines = ['Diff Guard: сокращение кода ' + Math.round(guard.reduction * 100) + '%'];
  for (const issue of guard.issues) lines.push('• [' + issue.severity + '] ' + issue.path + ': ' + issue.message);
  lines.push('Выбор: «Подтвердить сокращение (рефакторинг)» или «Вернуть полный код без сокращений».');
  return lines.join('\n');
}
