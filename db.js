/**
 * DualForge AI — db.js
 * Слой хранения IndexedDB: шлюзы/токены, проекты, сессии чатов по ролям, снапшоты файлов.
 * Контракт модуля: чистые async-функции, никаких обращений к DOM.
 */

export const DB_NAME = 'dualforge';
export const DB_VERSION = 1;
export const MAX_SNAPSHOTS = 50;
export const ROLES = Object.freeze(['theorist', 'technician']);

export const STORE = Object.freeze({
  KEYS: 'keys',
  PROJECTS: 'projects',
  SESSIONS: 'sessions',
  SNAPSHOTS: 'snapshots'
});

export const PULT_FIELDS = Object.freeze([
  'temperature', 'topP', 'topK', 'maxTokens',
  'frequencyPenalty', 'presencePenalty', 'streaming', 'reasoning', 'systemStyle'
]);

const DEFAULT_PULT = {
  temperature: 0.7,
  topP: 0.95,
  topK: 40,
  maxTokens: 4096,
  frequencyPenalty: 0,
  presencePenalty: 0,
  streaming: true,
  reasoning: 'auto',
  systemStyle: 'balanced',
  presetName: 'custom'
};

let _dbPromise = null;

export const now = () => Date.now();

export function uid(prefix = 'id') {
  let rnd;
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = crypto.getRandomValues(new Uint8Array(8));
    rnd = Array.prototype.map.call(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  } else {
    rnd = Math.random().toString(16).slice(2, 18);
  }
  return `${prefix}_${now().toString(36)}_${rnd}`;
}

export const clone = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

export function deepMerge(base, patch) {
  if (patch === undefined) return clone(base);
  if (base === null || typeof base !== 'object' || Array.isArray(base)) return clone(patch);
  const out = clone(base);
  for (const [key, value] of Object.entries(patch || {})) {
    if (value === undefined) continue;
    const prev = out[key];
    if (
      value !== null && typeof value === 'object' && !Array.isArray(value) &&
      prev !== null && typeof prev === 'object' && !Array.isArray(prev)
    ) {
      out[key] = deepMerge(prev, value);
    } else {
      out[key] = clone(value);
    }
  }
  return out;
}

/* ---------- низкий уровень ---------- */

export function openDB() {
  if (_dbPromise) return _dbPromise;
  _dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB недоступен в этом окружении'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE.KEYS)) {
        const keys = db.createObjectStore(STORE.KEYS, { keyPath: 'id' });
        keys.createIndex('by_provider', 'provider', { unique: false });
        keys.createIndex('by_updated', 'updatedAt', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE.PROJECTS)) {
        const projects = db.createObjectStore(STORE.PROJECTS, { keyPath: 'id' });
        projects.createIndex('by_updated', 'updatedAt', { unique: false });
        projects.createIndex('by_gateway', 'gatewayId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE.SESSIONS)) {
        const sessions = db.createObjectStore(STORE.SESSIONS, { keyPath: 'id' });
        sessions.createIndex('by_project', 'projectId', { unique: false });
        sessions.createIndex('by_project_role', ['projectId', 'role'], { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE.SNAPSHOTS)) {
        const snapshots = db.createObjectStore(STORE.SNAPSHOTS, { keyPath: 'id' });
        snapshots.createIndex('by_project_created', ['projectId', 'createdAt'], { unique: false });
      }
    };

    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    request.onerror = () => reject(request.error || new Error('Не удалось открыть IndexedDB'));
    request.onblocked = () => reject(new Error('IndexedDB заблокирован другой вкладкой приложения'));
  }).catch((error) => {
    _dbPromise = null;
    throw error;
  });
  return _dbPromise;
}

function rq(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Ошибка запроса IndexedDB'));
  });
}

async function withStores(names, mode, fn) {
  const db = await openDB();
  const list = Array.isArray(names) ? names : [names];
  return new Promise((resolve, reject) => {
    const tx = db.transaction(list, mode);
    const stores = {};
    for (const name of list) stores[name] = tx.objectStore(name);
    let result;
    let failed = false;
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error || new Error('Ошибка транзакции'));
    tx.onabort = () => reject(failed ? new Error('Транзакция прервана') : (tx.error || new Error('Транзакция отменена')));
    Promise.resolve(fn(stores, tx))
      .then((value) => { result = value; })
      .catch((error) => { failed = true; reject(error); try { tx.abort(); } catch (_) { /* уже завершена */ } });
  });
}

const withStore = (name, mode, fn) => withStores(name, mode, (stores, tx) => fn(stores[name], tx));

/* ---------- ШЛЮЗЫ, ТОКЕНЫ, ПУЛЬТ ИИ ---------- */

function blankGateway(id) {
  return {
    id,
    label: 'Новый шлюз',
    provider: 'aitunnel',
    baseUrl: 'https://api.aitunnel.ru/v1',
    apiKey: '',
    models: [],
    pult: clone(DEFAULT_PULT),
    github: { tokens: [], defaultTokenId: null },
    scope: 'global',
    schema: 1,
    createdAt: now(),
    updatedAt: now()
  };
}

export function mergeModels(current = [], incoming = []) {
  const map = new Map();
  for (const model of current) if (model && model.id) map.set(model.id, clone(model));
  for (const model of incoming) {
    if (!model || !model.id) continue;
    const prev = map.get(model.id);
    if (!prev) {
      map.set(model.id, { custom: true, enabled: true, ...clone(model) });
      continue;
    }
    if (prev.custom === true && model.fromPreset === true) continue;
    map.set(model.id, { ...prev, ...clone(model), custom: prev.custom !== false });
  }
  return Array.from(map.values());
}

export async function listGateways() {
  const rows = await withStore(STORE.KEYS, 'readonly', (s) => rq(s.getAll()));
  return rows.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

export async function getGateway(id) {
  if (!id) return null;
  const row = await withStore(STORE.KEYS, 'readonly', (s) => rq(s.get(id)));
  return row || null;
}

export async function saveGateway(patch = {}) {
  const id = patch.id || uid('gw');
  const prev = (await getGateway(id)) || blankGateway(id);
  const next = deepMerge(prev, { ...patch, id });
  next.models = mergeModels(prev.models || [], patch.models || []);
  next.pult = deepMerge(prev.pult || DEFAULT_PULT, patch.pult || {});
  next.github = deepMerge(prev.github || { tokens: [], defaultTokenId: null }, patch.github || {});
  next.github.tokens = Array.isArray(next.github.tokens) ? next.github.tokens : [];
  next.createdAt = prev.createdAt || now();
  next.updatedAt = now();
  await withStore(STORE.KEYS, 'readwrite', (s) => rq(s.put(next)));
  return next;
}

export async function deleteGateway(id) {
  return withStore(STORE.KEYS, 'readwrite', (s) => rq(s.delete(id)));
}

export async function upsertModel(gatewayId, model = {}) {
  const gw = await getGateway(gatewayId);
  if (!gw) throw new Error('upsertModel: шлюз не найден ' + gatewayId);
  const record = { enabled: true, custom: true, ...clone(model), id: model.id || uid('mdl') };
  const models = mergeModels(gw.models || [], [record]);
  return saveGateway({ id: gatewayId, models });
}

export async function removeModel(gatewayId, modelId) {
  const gw = await getGateway(gatewayId);
  if (!gw) return null;
  const models = (gw.models || []).filter((m) => m.id !== modelId);
  const next = { ...gw, models, updatedAt: now() };
  await withStore(STORE.KEYS, 'readwrite', (s) => rq(s.put(next)));
  return next;
}

export async function applyPultPreset(gatewayId, preset = {}) {
  const gw = await getGateway(gatewayId);
  if (!gw) throw new Error('applyPultPreset: шлюз не найден ' + gatewayId);
  const pult = deepMerge(gw.pult || DEFAULT_PULT, {});
  for (const field of PULT_FIELDS) {
    if (preset[field] !== undefined) pult[field] = clone(preset[field]);
  }
  pult.presetName = preset.name || 'preset';
  pult.presetAppliedAt = now();
  const next = { ...gw, pult, updatedAt: now() };
  await withStore(STORE.KEYS, 'readwrite', (s) => rq(s.put(next)));
  return next;
}

export async function saveGithubToken(gatewayId, token = {}) {
  const gw = (await getGateway(gatewayId)) || (await saveGateway({ id: gatewayId, label: 'GitHub' }));
  const list = Array.isArray(gw.github && gw.github.tokens) ? gw.github.tokens.slice() : [];
  const record = {
    id: token.id || uid('ght'),
    label: token.label || 'GitHub token',
    login: token.login || '',
    scopes: Array.isArray(token.scopes) ? token.scopes : [],
    token: token.token || ''
  };
  const index = list.findIndex((t) => t.id === record.id);
  if (index >= 0) list[index] = { ...list[index], ...record };
  else list.push(record);
  return saveGateway({
    id: gw.id,
    github: { tokens: list, defaultTokenId: (gw.github && gw.github.defaultTokenId) || record.id }
  });
}

export async function deleteGithubToken(gatewayId, tokenId) {
  const gw = await getGateway(gatewayId);
  if (!gw || !gw.github) return null;
  const tokens = (gw.github.tokens || []).filter((t) => t.id !== tokenId);
  const defaultTokenId = gw.github.defaultTokenId === tokenId ? (tokens[0] ? tokens[0].id : null) : gw.github.defaultTokenId;
  return saveGateway({ id: gatewayId, github: { tokens, defaultTokenId } });
}

/* ---------- ПРОЕКТЫ ---------- */

function blankProject(id) {
  return {
    id,
    name: 'Новый проект',
    repoOwner: '',
    repoName: '',
    branch: 'main',
    appId: 'com.dualforge.ai',
    gatewayId: null,
    pagesUrl: '',
    snapshotLimit: MAX_SNAPSHOTS,
    spend: { total: 0, doctor: 0, requests: 0, tokensIn: 0, tokensOut: 0 },
    createdAt: now(),
    updatedAt: now()
  };
}

export async function listProjects() {
  const rows = await withStore(STORE.PROJECTS, 'readonly', (s) => rq(s.getAll()));
  return rows.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

export async function getProject(id) {
  if (!id) return null;
  const row = await withStore(STORE.PROJECTS, 'readonly', (s) => rq(s.get(id)));
  return row || null;
}

export async function saveProject(patch = {}) {
  const id = patch.id || uid('prj');
  const prev = (await getProject(id)) || blankProject(id);
  const next = deepMerge(prev, { ...patch, id });
  next.spend = { total: 0, doctor: 0, requests: 0, tokensIn: 0, tokensOut: 0, ...(next.spend || {}) };
  next.createdAt = prev.createdAt || now();
  next.updatedAt = now();
  await withStore(STORE.PROJECTS, 'readwrite', (s) => rq(s.put(next)));
  return next;
}

export async function addSpend(projectId, amountRub, kind = 'total') {
  const project = await getProject(projectId);
  if (!project) return null;
  const amount = Number(amountRub) || 0;
  const spend = { total: 0, doctor: 0, requests: 0, tokensIn: 0, tokensOut: 0, ...(project.spend || {}) };
  spend.total = Number((spend.total + amount).toFixed(6));
  if (kind === 'doctor') spend.doctor = Number((spend.doctor + amount).toFixed(6));
  const next = { ...project, spend, updatedAt: now() };
  await withStore(STORE.PROJECTS, 'readwrite', (s) => rq(s.put(next)));
  return next;
}

export async function accountUsage(projectId, usage = {}) {
  const project = await getProject(projectId);
  if (!project) return null;
  const rub = Number(usage.rub) || 0;
  const spend = { total: 0, doctor: 0, requests: 0, tokensIn: 0, tokensOut: 0, ...(project.spend || {}) };
  spend.total = Number((spend.total + rub).toFixed(6));
  if (usage.kind === 'doctor') spend.doctor = Number((spend.doctor + rub).toFixed(6));
  spend.requests += Number(usage.requests || 1);
  spend.tokensIn += Number(usage.tokensIn || 0);
  spend.tokensOut += Number(usage.tokensOut || 0);
  const next = { ...project, spend, updatedAt: now() };
  await withStore(STORE.PROJECTS, 'readwrite', (s) => rq(s.put(next)));
  return next;
}

export async function deleteProject(projectId) {
  const sessions = await listSessions(projectId);
  const snapshots = await listSnapshots(projectId, Number.MAX_SAFE_INTEGER);
  return withStores([STORE.PROJECTS, STORE.SESSIONS, STORE.SNAPSHOTS], 'readwrite', (stores) => {
    const jobs = [rq(stores[STORE.PROJECTS].delete(projectId))];
    for (const session of sessions) jobs.push(rq(stores[STORE.SESSIONS].delete(session.id)));
    for (const snapshot of snapshots) jobs.push(rq(stores[STORE.SNAPSHOTS].delete(snapshot.id)));
    return Promise.all(jobs);
  });
}

/* ---------- СЕССИИ (ВЕТКИ ЧАТОВ ПО РОЛЯМ) ---------- */

export async function listSessions(projectId, role = null) {
  if (!projectId) return [];
  const rows = await withStore(STORE.SESSIONS, 'readonly', (s) => {
    if (role) return rq(s.index('by_project_role').getAll(IDBKeyRange.only([projectId, role])));
    return rq(s.index('by_project').getAll(IDBKeyRange.only(projectId)));
  });
  return rows.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

export async function getSession(id) {
  if (!id) return null;
  const row = await withStore(STORE.SESSIONS, 'readonly', (s) => rq(s.get(id)));
  return row || null;
}

export async function createSession({ projectId, role = 'theorist', title = '' } = {}) {
  if (!projectId) throw new Error('createSession: нужен projectId');
  const safeRole = ROLES.includes(role) ? role : 'theorist';
  const session = {
    id: uid('ses'),
    projectId,
    role: safeRole,
    title: title || (safeRole === 'theorist' ? 'Идеи и ТЗ' : 'Код и архитектура'),
    messages: [],
    tokens: { in: 0, out: 0 },
    cost: 0,
    archived: false,
    createdAt: now(),
    updatedAt: now()
  };
  await withStore(STORE.SESSIONS, 'readwrite', (s) => rq(s.put(session)));
  return session;
}

export async function appendMessage(sessionId, message = {}) {
  const session = await getSession(sessionId);
  if (!session) throw new Error('appendMessage: сессия не найдена ' + sessionId);
  const record = {
    id: message.id || uid('msg'),
    role: message.role || 'user',
    content: message.content || '',
    meta: clone(message.meta || null),
    at: message.at || now()
  };
  const messages = Array.isArray(session.messages) ? session.messages.concat([record]) : [record];
  const next = { ...session, messages, updatedAt: now() };
  await withStore(STORE.SESSIONS, 'readwrite', (s) => rq(s.put(next)));
  return record;
}

export async function patchSession(sessionId, patch = {}) {
  const session = await getSession(sessionId);
  if (!session) return null;
  const next = deepMerge(session, patch);
  next.id = session.id;
  next.projectId = session.projectId;
  next.role = session.role;
  next.updatedAt = now();
  await withStore(STORE.SESSIONS, 'readwrite', (s) => rq(s.put(next)));
  return next;
}

export async function deleteSession(sessionId) {
  return withStore(STORE.SESSIONS, 'readwrite', (s) => rq(s.delete(sessionId)));
}

/* ---------- СНАПШОТЫ ---------- */

export async function pushSnapshot({ projectId, label = '', files = {}, messageId = null, commitSha = null } = {}) {
  if (!projectId) throw new Error('pushSnapshot: нужен projectId');
  const record = {
    id: uid('snap'),
    projectId,
    label,
    files: clone(files || {}),
    fileCount: Object.keys(files || {}).length,
    messageId,
    commitSha,
    createdAt: now()
  };
  await withStore(STORE.SNAPSHOTS, 'readwrite', (s) => rq(s.put(record)));
  await pruneSnapshots(projectId);
  return record;
}

export async function listSnapshots(projectId, limit = MAX_SNAPSHOTS) {
  if (!projectId) return [];
  const rows = await withStore(STORE.SNAPSHOTS, 'readonly', (s) =>
    rq(s.index('by_project_created').getAll(IDBKeyRange.only(projectId)))
  );
  return rows
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
    .slice(0, limit);
}

export async function getSnapshot(id) {
  if (!id) return null;
  const row = await withStore(STORE.SNAPSHOTS, 'readonly', (s) => rq(s.get(id)));
  return row || null;
}

export async function getSnapshotFiles(id) {
  const snapshot = await getSnapshot(id);
  return snapshot ? clone(snapshot.files || {}) : null;
}

export async function pruneSnapshots(projectId) {
  const rows = await listSnapshots(projectId, Number.MAX_SAFE_INTEGER);
  const ordered = rows.slice().sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  const excess = ordered.slice(0, Math.max(0, ordered.length - MAX_SNAPSHOTS));
  if (!excess.length) return 0;
  await withStore(STORE.SNAPSHOTS, 'readwrite', (s) => Promise.all(excess.map((r) => rq(s.delete(r.id)))));
  return excess.length;
}

export async function deleteSnapshot(id) {
  return withStore(STORE.SNAPSHOTS, 'readwrite', (s) => rq(s.delete(id)));
}

/* ---------- СЛУЖЕБНОЕ ---------- */

export async function dbStats() {
  const names = Object.values(STORE);
  const db = await openDB();
  const result = {};
  await Promise.all(names.map((name) => new Promise((resolve, reject) => {
    const tx = db.transaction(name, 'readonly');
    const req = tx.objectStore(name).count();
    req.onsuccess = () => { result[name] = req.result; resolve(); };
    req.onerror = () => reject(req.error);
  })));
  return result;
}

export async function exportAll() {
  const dump = { version: DB_VERSION, exportedAt: now(), stores: {} };
  for (const name of Object.values(STORE)) {
    dump.stores[name] = await withStore(name, 'readonly', (s) => rq(s.getAll()));
  }
  return dump;
}

export async function importAll(dump, { merge = true } = {}) {
  if (!dump || !dump.stores) throw new Error('importAll: некорректный дамп');
  const written = {};
  for (const name of Object.values(STORE)) {
    const rows = Array.isArray(dump.stores[name]) ? dump.stores[name] : [];
    await withStores(name, 'readwrite', (stores) => {
      const store = stores[name];
      const jobs = [];
      if (!merge) jobs.push(rq(store.clear()));
      for (const row of rows) if (row && row.id) jobs.push(rq(store.put(row)));
      return Promise.all(jobs);
    });
    written[name] = rows.length;
  }
  return written;
}

export async function resetDatabase() {
  if (typeof indexedDB === 'undefined') return false;
  if (_dbPromise) {
    try { (await _dbPromise).close(); } catch (_) { /* уже закрыта */ }
    _dbPromise = null;
  }
  await new Promise((resolve, reject) => {
    const req = indexedDB.deleteDatabase(DB_NAME);
    req.onsuccess = () => resolve(true);
    req.onerror = () => reject(req.error || new Error('Не удалось удалить базу'));
    req.onblocked = () => resolve(false);
  });
  return true;
}
