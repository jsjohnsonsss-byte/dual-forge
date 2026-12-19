/**
 * DualForge AI — app.js
 * Запуск приложения: инициализация UI, роутинг, старт игры.
 * Обязательно: Capacitor, db, ai, economy, parser, modals, chat-ui, doctor, onboarding, settings-ui, net, github.
 */

import { initDb, getRecord, setRecord } from './db.js';
import { initEconomy } from './economy.js';
import { initParser } from './parser.js';
import { initModals } from './modals.js';
import { initChatUI } from './chat-ui.js';
import { initDoctor } from './doctor.js';
import { initOnboarding } from './onboarding.js';
import { initSettingsUI } from './settings-ui.js';
import { initNet } from './net.js';
import { initGithub } from './github.js';

// Инициализация глобального состояния
const App = {
  version: 'v6',
  isPlaying: false,
  lastTime: 0,
  config: {
    sound: true,
    vibration: true,
    hintShown: false,
    launches: 0
  },
  state: {
    score: 0,
    record: 0,
    room: 'theorist',
    direct: false,
    tariff: 'expert'
  }
};

// Загрузка рекорда и настроек
function loadState() {
  try {
    const record = getRecord('record');
    const config = getRecord('config');
    App.state.record = Number.isFinite(record) ? record : 0;
    App.config = { ...App.config, ...config };
  } catch (e) {
    console.error('Ошибка загрузки состояния:', e);
  }
}

// Сохранение рекорда и настроек
function saveState() {
  try {
    setRecord('record', App.state.record);
    setRecord('config', App.config);
  } catch (e) {
    console.error('Ошибка сохранения состояния:', e);
  }
}

// Обработчики событий UI
function bindUI() {
  document.getElementById('btnDrawer').addEventListener('click', () => {
    const drawer = document.getElementById('drawer');
    const scrim = document.getElementById('drawerScrim');
    drawer.hidden = false;
    drawer.setAttribute('aria-hidden', 'false');
    scrim.hidden = false;
    document.body.classList.add('no-scroll');
  });

  document.getElementById('btnDrawerClose').addEventListener('click', () => {
    const drawer = document.getElementById('drawer');
    const scrim = document.getElementById('drawerScrim');
    drawer.setAttribute('aria-hidden', 'true');
    setTimeout(() => { drawer.hidden = true; }, 250);
    scrim.hidden = true;
    document.body.classList.remove('no-scroll');
  });

  document.getElementById('btnMemory').addEventListener('click', () => {
    alert('Память проекта: в разработке');
  });

  document.getElementById('btnPages').addEventListener('click', () => {
    alert('GitHub Pages: в разработке');
  });

  document.getElementById('btnCompact').addEventListener('click', () => {
    document.getElementById('chatFeed').classList.toggle('is-compact');
  });

  document.querySelectorAll('.room-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.room-tab').forEach(t => t.classList.remove('is-active'));
      tab.classList.add('is-active');
      App.state.room = tab.dataset.room;
    });
  });

  document.getElementById('directMode').addEventListener('change', (e) => {
    App.state.direct = e.target.checked;
  });

  document.querySelectorAll('.tariff').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tariff').forEach(b => b.classList.remove('is-active'));
      btn.classList.add('is-active');
      App.state.tariff = btn.dataset.tariff;
    });
  });

  document.getElementById('btnSend').addEventListener('click', () => {
    const input = document.getElementById('promptInput');
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    input.rows = 1;
    console.log('Отправка:', text);
  });

  document.getElementById('promptInput').addEventListener('input', function () {
    this.rows = Math.min(6, Math.max(1, this.value.split('\n').length));
  });

  document.getElementById('btnFiles').addEventListener('click', () => {
    document.getElementById('filePicker').click();
  });

  document.getElementById('filePicker').addEventListener('change', (e) => {
    const files = Array.from(e.target.files || []);
    console.log('Файлы:', files.map(f => f.name).join(', '));
  });

  document.getElementById('btnExpand').addEventListener('click', () => {
    const composer = document.getElementById('composer');
    composer.classList.toggle('is-expanded');
    document.getElementById('btnExpand').ariaPressed = composer.classList.contains('is-expanded');
  });

  document.querySelectorAll('.tab').forEach(tab => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.tab').forEach(t => t.classList.remove('is-active'));
      tab.classList.add('is-active');
      console.log('Переключение раздела:', tab.dataset.view);
    });
  });

  document.getElementById('btnNewChat').addEventListener('click', () => {
    console.log('Новый чат');
  });
}

// Инициализация всех модулей
function initAll() {
  initDb();
  initEconomy();
  initParser();
  initModals();
  initChatUI();
  initDoctor();
  initOnboarding();
  initSettingsUI();
  initNet();
  initGithub();
}

// Запуск приложения
function startApp() {
  loadState();
  bindUI();
  initAll();
  console.log(`DualForge AI ${App.version} запущен`);
}

// Обработка ошибок
window.onerror = function (message, source, line, col, error) {
  console.error('Global error:', { message, source, line, col, error });
};

window.addEventListener('unhandledrejection', function (event) {
  console.error('Unhandled rejection:', event.reason);
});

// Старт после загрузки DOM
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', startApp);
} else {
  startApp();
}