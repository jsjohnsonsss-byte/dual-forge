/**
 * DualForge AI — github.js
 * GitHub REST API v3 через universalFetch. Все чтения толерантны к 404 и 409 (пустой репозиторий).
 * Сброс проекта всегда оставляет ветку живой: базовые файлы памяти коммитятся тем же коммитом.
 */

import { universalFetch, redactSecrets } from './net.js';

export const GH_API_BASE = 'https://api.github.com';
export const GH_ACCEPT = 'application/vnd.github+json';
export const GH_API_VERSION = '2022-11-28';
export const GH_UA = 'DualForge-AI';
export const MEMORY_FILES = Object.freeze(['.ai-rules.md', 'ARCHITECTURE.md', 'DEVLOG.md']);
export const TREE_START = '<!-- DF:TREE:START -->';
export const TREE_END = '<!-- DF:TREE:END -->';

export const BINARY_EXT = Object.freeze([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'ico', 'bmp', 'svg', 'psd', 'fig',
  'mp3', 'wav', 'ogg', 'm4a', 'mp4', 'webm', 'mov',
  'zip', 'apk', 'aab', 'jar', 'jks', 'keystore',
  'ttf', 'otf', 'woff', 'woff2', 'pdf'
]);

export const CODE_EXT = Object.freeze([
  'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'vue', 'svelte',
  'css', 'scss', 'less', 'html', 'htm', 'json', 'md', 'txt',
  'yml', 'yaml', 'xml', 'java', 'kt', 'kts', 'gradle', 'properties',
  'sql', 'sh', 'bat', 'toml', 'ini', 'cfg', 'env'
]);

export const IGNORED_DIRS = Object.freeze([
  'node_modules', '.git', 'dist', 'build', 'out', 'coverage',
  '.gradle', '.idea', '.vscode', 'android', 'ios'
]);

export function extOf(path = '') {
  const base = String(path).split('?')[0].split('#')[0].split('/').pop() || '';
  const dot = base.lastIndexOf('.');
  return dot <= 0 ? '' : base.slice(dot + 1).toLowerCase();
}

export function isBinaryPath(path) {
  return BINARY_EXT.includes(extOf(path));
}

export function isIgnoredPath(path) {
  const parts = String(path || '').replace(/^\/+/, '').split('/').filter(Boolean);
  if (!parts.length) return true;
  return parts.some((part) => IGNORED_DIRS.includes(part));
}

export function isCodePath(path) {
  const p = String(path || '');
  const base = p.split('/').pop() || '';
  if (!p || !base || isBinaryPath(p)) return false;
  if (base === 'package-lock.json' || /\.lock$/i.test(base)) return false;
  return CODE_EXT.includes(extOf(p)) || !base.includes('.');
}

export function normalizeRepoPath(path) {
  return String(path || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/\/{2,}/g, '/')
    .replace(/^\/+|\/+$/g, '');
}

export function utf8ToBase64(text) {
  const bytes = new TextEncoder().encode(String(text ?? ''));
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode.apply(null, Array.from(chunk));
  }
  return btoa(binary);
}

export function base64ToUtf8(b64) {
  const clean = String(b64 ?? '').replace(/\s+/g, '');
  if (!clean) return '';
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

export function buildTreeSection(files, { limit = 400 } = {}) {
  const all = (Array.isArray(files) ? files : Object.keys(files || {}))
    .map((item) => normalizeRepoPath(typeof item === 'string' ? item : item.path))
    .filter((p) => p && !isIgnoredPath(p) && isCodePath(p));
  const unique = Array.from(new Set(all)).sort();
  const shown = unique.slice(0, limit);
  const lines = shown.map((p) => `- \`${p}\` — ${extOf(p) || 'no-ext'}`);
  if (unique.length > shown.length) lines.push(`- … ещё ${unique.length - shown.length} файлов не показаны`);
  return lines.length ? lines.join('\n') : '- (пока нет файлов)';
}

export function patchArchitectureDoc(doc, files, meta = {}) {
  const section = buildTreeSection(files, meta);
  const body = String(doc || '').trim();
  const hasBlock = body.includes(TREE_START) && body.includes(TREE_END);
  if (hasBlock) {
    const head = body.slice(0, body.indexOf(TREE_START));
    const tail = body.slice(body.indexOf(TREE_END) + TREE_END.length);
    return `${head}${TREE_START}\n${section}\n${TREE_END}${tail}`;
  }
  const base = body || '# ARCHITECTURE.md\n\n## Назначение\n\nКарта модулей проекта DualForge AI. Текстовые описания модулей сохраняются вручную.\n';
  return `${base}\n\n## Дерево файлов\n\n${TREE_START}\n${section}\n${TREE_END}\n`;
}

export const INITIAL_SEEDS = Object.freeze({
  'ARCHITECTURE.md': '# ARCHITECTURE.md\n\n## Назначение\n\nКарта модулей проекта DualForge AI. Текстовые описания модулей сохраняются вручную.\n\n## Дерево файлов\n\n<!-- DF:TREE:START -->\n- (пока нет файлов)\n<!-- DF:TREE:END -->\n',
  'DEVLOG.md': '# DEVLOG.md\n\n## Журнал разработки\n\n- Проект инициализирован чистым листом.\n',
  '.ai-rules.md': '# .ai-rules.md\n\n- Модули ES6+ по 150–300 строк, без гигантских файлов.\n- Каждый файл выдаётся целиком, без заглушек.\n- Экспортируемые имена модулей не меняются.\n'
});

export function createGithub(config = {}) {
  const state = {
    token: String(config.token || '').trim(),
    owner: String(config.owner || '').trim(),
    repo: String(config.repo || '').trim(),
    branch: String(config.branch || 'main').trim() || 'main',
    apiBase: String(config.apiBase || GH_API_BASE).replace(/\/+$/, ''),
    timeoutMs: Number(config.timeoutMs) || 180000,
    permissions: null,
    empty: false,
    lastCheck: null
  };

  const encodePath = (path) => String(path).split('/').map(encodeURIComponent).join('/');
  const repoPath = (suffix = '') => `/repos/${encodeURIComponent(state.owner)}/${encodeURIComponent(state.repo)}${suffix}`;
  const isMissingStatus = (status) => status === 404 || status === 409 || status === 451;

  function authHeaders(extra = {}) {
    const headers = { Accept: GH_ACCEPT, 'X-GitHub-Api-Version': GH_API_VERSION, 'User-Agent': GH_UA, ...extra };
    if (state.token) headers.Authorization = `Bearer ${state.token}`;
    return headers;
  }

  async function request(path, options = {}) {
    const url = path.startsWith('http') ? path : `${state.apiBase}${path}`;
    const res = await universalFetch(url, {
      method: options.method || 'GET',
      headers: authHeaders(options.headers || {}),
      json: options.body === undefined ? undefined : options.body,
      timeoutMs: state.timeoutMs,
      maxAttempts: options.maxAttempts || 3,
      signal: options.signal || null,
      label: 'github'
    });

    let data = res.data;
    if (typeof data === 'string') {
      const trimmed = data.trim();
      if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        try { data = JSON.parse(trimmed); } catch (_) { data = trimmed; }
      }
    }

    const headers = res.headers || {};
    const out = {
      ok: !!res.ok,
      status: Number(res.status) || 0,
      statusText: res.statusText || '',
      headers,
      data,
      text: res.text || '',
      network: !!res.network,
      error: null,
      missing: false,
      rateLimit: {
        remaining: Number(headers['x-ratelimit-remaining']),
        reset: Number(headers['x-ratelimit-reset'])
      }
    };

    if (!out.ok) {
      out.missing = isMissingStatus(out.status);
      const payload = data && typeof data === 'object' ? (data.message || data.error) : null;
      out.error = redactSecrets(String(payload || res.text || 'GitHub API error').slice(0, 600));
    }
    return out;
  }

  function expect(res, what) {
    if (res && res.ok) return res.data;
    const error = new Error(`${what}: HTTP ${res ? res.status : 0} ${res && res.error ? res.error : ''}`.trim());
    error.status = res ? res.status : 0;
    error.missing = Boolean(res && res.missing);
    error.response = res || null;
    throw error;
  }

  async function getRepo() {
    const res = await request(repoPath());
    return res.ok ? res.data : null;
  }

  async function probeState() {
    const repoRes = await request(repoPath());
    if (repoRes.status === 401 || repoRes.status === 404) {
      return { ok: false, reason: repoRes.status === 401 ? 'bad-token' : 'repo-not-found', empty: true, hasBranch: false };
    }
    if (!repoRes.ok) return { ok: false, reason: 'http-' + repoRes.status, empty: true, hasBranch: false };

    const info = repoRes.data || {};
    const branchRes = await request(repoPath(`/branches/${encodeURIComponent(state.branch)}`));
    const hasBranch = branchRes.ok && !!branchRes.data;
    const empty = !hasBranch || Number(info.size) === 0;
    return {
      ok: true,
      empty,
      hasBranch,
      defaultBranch: info.default_branch || null,
      sizeKb: Number(info.size) || 0,
      permissions: info.permissions || null
    };
  }

  async function checkAccess() {
    const result = {
      ok: false, canRead: false, canWrite: false, empty: false,
      branch: state.branch, defaultBranch: null, permissions: null,
      reason: '', status: 0
    };

    const repoRes = await request(repoPath());
    result.status = repoRes.status;
    if (repoRes.status === 401) { result.reason = 'bad-token'; return result; }
    if (repoRes.status === 404) { result.reason = 'repo-not-found'; return result; }
    if (!repoRes.ok) { result.reason = `repo-http-${repoRes.status}`; return result; }

    const info = repoRes.data || {};
    result.canRead = true;
    result.permissions = info.permissions || null;
    result.defaultBranch = info.default_branch || null;
    result.empty = Number(info.size) === 0;
    state.permissions = result.permissions;
    state.empty = result.empty;

    const pushAllowed = result.permissions ? result.permissions.push !== false : true;
    const branchRes = await request(repoPath(`/branches/${encodeURIComponent(state.branch)}`));

    if (branchRes.missing || !branchRes.ok) {
      result.ok = true;
      result.empty = true;
      result.canWrite = pushAllowed;
      result.reason = pushAllowed ? 'empty-repo-ready' : 'empty-repo-readonly';
      state.lastCheck = result;
      return result;
    }

    result.ok = true;
    result.canWrite = pushAllowed;
    result.reason = pushAllowed ? 'ready' : 'readonly';
    state.lastCheck = result;
    return result;
  }

  async function getFile(path, ref = state.branch) {
    const p = normalizeRepoPath(path);
    if (!p) return null;
    const res = await request(repoPath(`/contents/${encodePath(p)}?ref=${encodeURIComponent(ref)}`));
    if (res.missing || !res.ok || !res.data || Array.isArray(res.data)) return null;
    const content = res.data.content ? base64ToUtf8(res.data.content) : '';
    return {
      path: p,
      sha: res.data.sha || null,
      size: Number(res.data.size) || content.length,
      encoding: res.data.encoding || 'base64',
      type: res.data.type || 'file',
      content
    };
  }

  async function getFileSha(path, ref = state.branch) {
    const file = await getFile(path, ref);
    return file ? file.sha : null;
  }

  async function getMemoryFiles(ref = state.branch) {
    const out = { files: {}, missing: [], list: [] };
    await Promise.all(MEMORY_FILES.map(async (path) => {
      const file = await getFile(path, ref);
      if (file) {
        out.files[path] = file.content;
        out.list.push({ path, sha: file.sha, size: file.size });
      } else {
        out.files[path] = null;
        out.missing.push(path);
      }
    }));
    return out;
  }

  async function tryHead(path, ref = state.branch) {
    const p = normalizeRepoPath(path);
    if (!p) return { exists: false, empty: true, sha: null, status: 404 };
    const res = await request(repoPath(`/contents/${encodePath(p)}?ref=${encodeURIComponent(ref)}`));
    if (res.status === 409) return { exists: false, empty: true, sha: null, status: 409 };
    if (res.missing || !res.ok) return { exists: false, empty: false, sha: null, status: res.status };
    const data = res.data;
    return { exists: !!(data && !Array.isArray(data)), empty: false, sha: (data && data.sha) || null, status: res.status };
  }

  async function listTree(ref = state.branch) {
    const branchRes = await request(repoPath(`/branches/${encodeURIComponent(ref)}`));
    if (branchRes.missing || !branchRes.ok) return [];

    const headSha = branchRes.data && branchRes.data.commit && branchRes.data.commit.sha;
    const targets = [ref, state.branch, headSha].filter(Boolean);

    for (const target of targets) {
      const res = await request(repoPath(`/git/trees/${encodeURIComponent(target)}?recursive=1`));
      if (res.missing || !res.ok) continue;
      const tree = res.data && Array.isArray(res.data.tree) ? res.data.tree : null;
      if (tree) {
        return tree
          .filter((node) => node && node.type === 'blob' && node.path)
          .map((node) => ({ path: node.path, sha: node.sha || null, size: node.size || 0 }));
      }
    }
    return [];
  }

  async function listAllPaths(ref = state.branch) {
    const tree = await listTree(ref);
    return tree.map((node) => node.path);
  }

  async function putFile(path, content, message, options = {}) {
    const p = normalizeRepoPath(path);
    const body = {
      message: message || `DualForge: обновлён ${p}`,
      content: utf8ToBase64(content ?? ''),
      branch: options.branch || state.branch
    };
    if (options.sha) body.sha = options.sha;
    const res = await request(repoPath(`/contents/${encodePath(p)}`), { method: 'PUT', body });
    const data = expect(res, `PUT ${p}`);
    return { path: p, sha: data && data.content ? data.content.sha : null, commit: (data && data.commit) || null };
  }

  async function deleteFile(path, message, options = {}) {
    const p = normalizeRepoPath(path);
    const sha = options.sha || (await getFileSha(p, options.branch || state.branch));
    if (!sha) return { path: p, deleted: false, reason: 'not-found' };
    const body = { message: message || `DualForge: удалён ${p}`, sha, branch: options.branch || state.branch };
    const res = await request(repoPath(`/contents/${encodePath(p)}`), { method: 'DELETE', body });
    const data = expect(res, `DELETE ${p}`);
    return { path: p, deleted: true, commit: (data && data.commit) || null };
  }

  function normalizeEntries(entries) {
    const list = Array.isArray(entries)
      ? entries
      : Object.entries(entries || {}).map(([path, content]) => ({ path, content }));
    const map = new Map();
    for (const raw of list) {
      if (!raw) continue;
      const path = normalizeRepoPath(raw.path);
      if (!path) continue;
      const del = raw.content === null || raw.delete === true;
      map.set(path, {
        path,
        delete: del,
        text: del ? null : String(raw.content ?? ''),
        base64: raw.base64 === true,
        mode: raw.mode || '100644'
      });
    }
    return Array.from(map.values());
  }

  async function commitSequential(list, message, branch) {
    const committed = [];
    for (const entry of list) {
      if (entry.delete) {
        committed.push(await deleteFile(entry.path, message, { branch }));
        continue;
      }
      const sha = await getFileSha(entry.path, branch).catch(() => null);
      committed.push(await putFile(entry.path, entry.text, message, { branch, sha: sha || undefined }));
    }
    return { ok: true, mode: 'contents-fallback', committed, entries: list };
  }

  async function commitViaTrees(list, message, branch) {
    const refRes = await request(repoPath(`/git/ref/heads/${encodeURIComponent(branch)}`));
    if (refRes.missing || !refRes.ok) return commitSequential(list, message, branch);

    const headSha = refRes.data.object.sha;
    const commitRes = await request(repoPath(`/git/commits/${headSha}`));
    const baseTree = commitRes.ok && commitRes.data && commitRes.data.tree ? commitRes.data.tree.sha : null;

    const treeEntries = [];
    for (const entry of list) {
      if (entry.delete) {
        treeEntries.push({ path: entry.path, mode: '100644', type: 'blob', sha: null });
        continue;
      }
      const blobRes = await request(repoPath('/git/blobs'), {
        method: 'POST',
        body: { content: entry.base64 ? entry.text : utf8ToBase64(entry.text), encoding: 'base64' }
      });
      if (!blobRes.ok) return commitSequential(list, message, branch);
      const blob = blobRes.data;
      treeEntries.push({ path: entry.path, mode: entry.mode, type: 'blob', sha: blob.sha });
    }

    const treeBody = { tree: treeEntries };
    if (baseTree) treeBody.base_tree = baseTree;
    const treeRes = await request(repoPath('/git/trees'), { method: 'POST', body: treeBody });
    if (!treeRes.ok) return commitSequential(list, message, branch);

    const commitBody = { message, tree: treeRes.data.sha, parents: [headSha] };
    const commitRes2 = await request(repoPath('/git/commits'), { method: 'POST', body: commitBody });
    if (!commitRes2.ok) return commitSequential(list, message, branch);

    const patchRes = await request(repoPath(`/git/refs/heads/${encodeURIComponent(branch)}`), {
      method: 'PATCH',
      body: { sha: commitRes2.data.sha, force: false }
    });

    return {
      ok: true,
      mode: patchRes.ok ? 'trees' : 'trees-commit-only',
      sha: commitRes2.data.sha,
      tree: treeRes.data.sha,
      url: commitRes2.data.html_url || '',
      entries: list,
      files: list.filter((entry) => !entry.delete).map((entry) => entry.path),
      removed: list.filter((entry) => entry.delete).map((entry) => entry.path)
    };
  }

  async function commitEntries(entries, message = 'DualForge: обновление файлов', options = {}) {
    const branch = options.branch || state.branch;
    const list = normalizeEntries(entries);
    if (!list.length) return { ok: true, mode: 'noop', committed: [], entries: [] };

    const tree = await listTree(branch);
    if (tree.length === 0) {
      const committed = [];
      const skipped = [];
      for (const entry of list) {
        if (entry.delete) { skipped.push(entry.path); continue; }
        committed.push(await putFile(entry.path, entry.text, message, { branch }));
      }
      return { ok: true, mode: 'contents-first', committed, skipped, entries: list };
    }

    if (list.length === 1) {
      const [entry] = list;
      if (entry.delete) {
        return { ok: true, mode: 'contents', committed: [await deleteFile(entry.path, message, { branch })], entries: list };
      }
      const sha = await getFileSha(entry.path, branch);
      const put = await putFile(entry.path, entry.text, message, { branch, sha: sha || undefined });
      return { ok: true, mode: 'contents', committed: [put], entries: list };
    }

    return commitViaTrees(list, message, branch);
  }

  async function deleteMultipleFiles(paths, message = 'DualForge: удаление файлов', options = {}) {
    const list = (Array.isArray(paths) ? paths : []).map(normalizeRepoPath).filter(Boolean);
    if (!list.length) return { ok: true, mode: 'noop', deleted: [] };
    const res = await commitEntries(list.map((path) => ({ path, content: null, delete: true })), message, options);
    return { ...res, deleted: list };
  }

  async function commitInitialSeeds(branch, message, seeds) {
    const entries = Object.entries(seeds || INITIAL_SEEDS).map(([path, content]) => ({ path, content }));
    const result = await commitEntries(entries, message || 'DualForge: инициализация памяти проекта', { branch });
    return result;
  }

  async function resetProjectToClean(initialFiles = {}, message = 'DualForge: сброс репозитория к чистому листу', options = {}) {
    const branch = options.branch || state.branch;
    const seeds = {};
    const provided = initialFiles && Object.keys(initialFiles).length ? initialFiles : INITIAL_SEEDS;
    for (const [rawPath, content] of Object.entries(provided || {})) {
      const path = normalizeRepoPath(rawPath);
      if (path) seeds[path] = typeof content === 'string' ? content : String(content ?? '');
    }

    const current = await listAllPaths(branch).catch(() => []);
    const entries = [];
    for (const path of current) if (!(path in seeds)) entries.push({ path, content: null, delete: true });
    for (const [path, content] of Object.entries(seeds)) entries.push({ path, content });

    let result = null;
    if (entries.length) {
      result = await commitEntries(entries, message, { branch }) || null;
    } else {
      result = await commitInitialSeeds(branch, message, seeds);
    }

    const stateAfter = await probeState().catch(() => null);
    if (stateAfter && !stateAfter.hasBranch) {
      result = await commitInitialSeeds(branch, message, seeds);
    }

    return {
      ...(result || {}),
      ok: true,
      kept: Object.keys(seeds),
      removed: entries.filter((entry) => entry.content === null).map((entry) => entry.path),
      branch
    };
  }

  async function ensureMemoryFiles(options = {}) {
    const branch = options.branch || state.branch;
    const existing = await getMemoryFiles(branch).catch(() => ({ files: {}, missing: MEMORY_FILES.slice() }));
    const entries = [];
    for (const path of MEMORY_FILES) {
      if (!existing.files || !existing.files[path]) entries.push({ path, content: INITIAL_SEEDS[path] || '' });
    }
    if (!entries.length) return { committed: false, paths: [], reason: 'memory-exists' };
    const result = await commitEntries(entries, options.message || 'DualForge: инициализация памяти проекта', { branch });
    return { committed: true, paths: entries.map((entry) => entry.path), result };
  }

  async function updateArchitecture({ files = null, commit = false, message = 'DualForge: обновлено дерево ARCHITECTURE.md' } = {}) {
    const current = await getFile('ARCHITECTURE.md');
    const paths = Array.isArray(files) ? files : await listAllPaths();
    const next = patchArchitectureDoc(current ? current.content : '', paths);
    const changed = next !== (current ? current.content : '');
    if (!commit || !changed) return { changed, content: next, previous: current ? current.content : null, committed: null };
    const put = await putFile('ARCHITECTURE.md', next, message, { sha: current ? current.sha : undefined });
    return { changed: true, content: next, previous: current ? current.content : null, committed: put };
  }

  function mapRun(run) {
    if (!run) return null;
    return {
      id: run.id, name: run.name || '', status: run.status || '', conclusion: run.conclusion || '',
      branch: run.head_branch || '', sha: String(run.head_sha || '').slice(0, 7),
      event: run.event || '', attempt: run.run_attempt || 1,
      createdAt: run.created_at || '', updatedAt: run.updated_at || '', url: run.html_url || ''
    };
  }

  async function listRuns({ perPage = 10, workflow = '' } = {}) {
    const suffix = workflow ? `/actions/workflows/${encodeURIComponent(workflow)}/runs` : '/actions/runs';
    const res = await request(repoPath(`${suffix}?per_page=${Math.max(1, Math.min(100, perPage))}`));
    if (!res.ok) return [];
    const runs = res.data && Array.isArray(res.data.workflow_runs) ? res.data.workflow_runs : [];
    return runs.map(mapRun);
  }

  async function getRun(runId) {
    const res = await request(repoPath(`/actions/runs/${encodeURIComponent(runId)}`));
    return res.ok ? mapRun(res.data) : null;
  }

  async function getRunJobs(runId) {
    const res = await request(repoPath(`/actions/runs/${encodeURIComponent(runId)}/jobs?per_page=50`));
    if (!res.ok) return [];
    return res.data && Array.isArray(res.data.jobs) ? res.data.jobs : [];
  }

  async function getAnnotations(jobId) {
    const res = await request(repoPath(`/check-runs/${encodeURIComponent(jobId)}/annotations`));
    if (!res.ok) return [];
    return Array.isArray(res.data) ? res.data : [];
  }

  async function downloadRunLogs(runId) {
    try {
      const res = await universalFetch(`${state.apiBase}${repoPath(`/actions/runs/${encodeURIComponent(runId)}/logs`)}`, {
        method: 'GET',
        headers: authHeaders(),
        timeoutMs: state.timeoutMs,
        maxAttempts: 2,
        label: 'github-logs'
      });
      if (!res.ok) return { ok: false, status: res.status, reason: 'logs-unavailable' };
      const contentType = String((res.headers && res.headers['content-type']) || '');
      if (/zip|octet-stream/i.test(contentType)) {
        return { ok: true, zip: true, reason: 'zip-not-parseable-in-webview', bytes: (res.text || '').length };
      }
      return { ok: true, zip: false, text: String(res.text || '').slice(0, 20000) };
    } catch (error) {
      return { ok: false, status: 0, reason: redactSecrets(error && error.message ? error.message : String(error)) };
    }
  }

  async function collectDiagnostics(runId) {
    const run = await getRun(runId);
    const jobs = await getRunJobs(runId);
    const failedSteps = [];
    const annotations = [];
    const jobSummaries = [];

    for (const job of jobs) {
      const broken = (job.steps || []).filter((step) => step && ['failure', 'timed_out', 'cancelled', 'action_required'].includes(step.conclusion));
      jobSummaries.push({ id: job.id, name: job.name || '', conclusion: job.conclusion || '', failed: broken.map((step) => step.name) });
      if (!broken.length) continue;
      for (const step of broken) failedSteps.push({ job: job.name || '', step: step.name || '', conclusion: step.conclusion, number: step.number });
      const list = await getAnnotations(job.id);
      for (const annotation of list) {
        annotations.push({
          job: job.name || '',
          level: annotation.annotation_level || '',
          path: annotation.path || '',
          line: annotation.start_line || 0,
          title: annotation.title || '',
          message: redactSecrets(String(annotation.message || '').slice(0, 800))
        });
      }
    }

    return {
      runId,
      run,
      status: run ? run.status : '',
      conclusion: run ? run.conclusion : '',
      failedSteps,
      annotations,
      jobs: jobSummaries,
      summary: failedSteps.length
        ? `Упало шагов: ${failedSteps.length}; аннотаций: ${annotations.length}`
        : 'Падений не найдено',
      logs: null
    };
  }

  async function waitForRun(runId, options = {}) {
    const intervalMs = Number(options.intervalMs) || 12000;
    const timeoutMs = Number(options.timeoutMs) || 15 * 60 * 1000;
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      if (options.signal && options.signal.aborted) return null;
      const run = await getRun(runId);
      if (!run) return null;
      if (run.status === 'completed') return run;
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
    return null;
  }

  return {
    state,
    setToken(token) { state.token = String(token || '').trim(); },
    setBranch(branch) { state.branch = String(branch || 'main').trim() || 'main'; },
    getRepo,
    probeState,
    checkAccess,
    getFile,
    getFileSha,
    getMemoryFiles,
    tryHead,
    listTree,
    listAllPaths,
    putFile,
    deleteFile,
    commitEntries,
    commitInitialSeeds,
    deleteMultipleFiles,
    resetProjectToClean,
    ensureMemoryFiles,
    updateArchitecture,
    listRuns,
    getRun,
    getRunJobs,
    getAnnotations,
    downloadRunLogs,
    collectDiagnostics,
    waitForRun
  };
}
