/**
 * ai-assistant.js — персональный ИИ-ассистент Aero Calendar на DeepSeek API (Этап 3).
 *
 * Контракт ответа модели (строго JSON):
 *   { "reply": "текст для озвучки", "actions": [ { "type": "...", ... } ] }
 *
 * Возможности:
 *  - системный промпт собирается перед каждым запросом: локальная дата и время,
 *    погода из кэша weather.js (aero_weather_cache_v1), события/напоминания и будильники;
 *  - последние 10 сообщений диалога уходят в API, чтобы работали уточнения
 *    («перенеси это на час позже», «удали последний»);
 *  - безопасный парсинг (JSON-обёртки, обрезка мусора) и валидация дат/времени;
 *  - все изменения применяются только через методы state.js;
 *  - снимок events/alarms до применения даёт кнопку «Отменить изменения»;
 *  - история чата в localStorage (aero_ai_chat_v1, последние 40 сообщений);
 *  - офлайн-слой (Часть 1): local-parser.js перехватывает таймеры, будильники,
 *    простые события, расписание и погоду до проверки ключа и до сети;
 *  - export askAssistant(text, { fromVoice }) — точка входа для голосового модуля Этапа 4.
 */

import {
  ALARM_MELODY_IDS,
  DEFAULT_AI_BASE_URL,
  DEFAULT_AI_MODEL,
  SEASON_MODES,
  addAlarm,
  addEvent,
  formatISODate,
  getState,
  normalizeAiBaseUrl,
  normalizeAiModel,
  parseISODate,
  removeAlarm,
  removeEvent,
  restoreEventsAndAlarms,
  setSeasonMode,
  setSelectedDate,
  subscribe,
  updateAlarm,
  updateEvent,
} from './state.js';
import { describeWeather, getWeather } from './weather.js';
import { SEASON_TITLES } from './seasons.js';
import { isSpeaking, speak, stopSpeaking } from './voice.js';
import { formatTimerDuration, startTimer } from './alarms.js';
import { parseLocalCommand } from './local-parser.js';
import { openSystemAlarms } from './system-alarm.js';

/** Краткая схема контракта — используется в подсказках интерфейса. */
export const ASSISTANT_CONTRACT = `{
  "reply": "текст для озвучки",
  "actions": [
    { "type": "add_event", "data": { "title": "…", "date": "YYYY-MM-DD", "time": "HH:MM", "eventType": "event | reminder", "notes": "" } },
    { "type": "add_alarm", "data": { "time": "HH:MM", "label": "…", "days": [1,2,3,4,5], "date": null, "melody": "crystal | aero | soft | chime" } },
    { "type": "set_timer", "data": { "seconds": 900, "label": "Проверить духовку" } }
  ]
}`;

/* ===== Константы ===== */

const CHAT_KEY = 'aero_ai_chat_v1';
const CHAT_LIMIT = 40;
const API_HISTORY_LIMIT = 10;
const WEATHER_CACHE_KEY = 'aero_weather_cache_v1';
const REQUEST_TIMEOUT = 45000;
const MAX_ACTIONS = 25;
const MAX_EVENTS_IN_PROMPT = 80;
const MAX_ALARMS_IN_PROMPT = 40;
const DEFAULT_NOTE = 'Enter — отправить, Shift+Enter — новая строка. История чата хранится только в браузере.';

/** Временная подсказка для одного тихого повтора, если модель ответила не-JSON. */
const JSON_RETRY_HINT = 'Ответ не является валидным JSON. Верни ТОЛЬКО JSON-объект {"reply":"...","actions":[...]} без пояснений и markdown.';

const WEEKDAYS_FULL = [
  'понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота', 'воскресенье',
];

const WEEKDAYS_SHORT = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];

const MONTHS_GENITIVE = [
  'января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
  'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря',
];

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Модель может прислать chord/beep из контракта — приводим к реальным мелодиям проекта. */
const MELODY_ALIASES = {
  crystal: 'crystal',
  aero: 'aero',
  soft: 'soft',
  chime: 'chime',
  chord: 'soft',
  beep: 'chime',
};

const ERROR_MESSAGES = {
  network: 'Не удалось связаться с DeepSeek. Проверьте интернет-соединение и попробуйте ещё раз.',
  timeout: 'DeepSeek слишком долго не отвечает. Отправьте команду ещё раз чуть позже.',
  unauthorized: 'DeepSeek отклонил API-ключ (ошибка 401). Проверьте ключ в настройках.',
  payment: 'На балансе DeepSeek недостаточно средств (ошибка 402). Пополните баланс, чтобы ассистент снова заработал.',
  'rate-limit': 'Слишком много запросов к DeepSeek (ошибка 429). Подождите минуту и повторите.',
  'bad-request': 'DeepSeek отклонил запрос (ошибка 400). Проверьте Base URL и модель в расширенных настройках ИИ.',
  server: 'Сервис DeepSeek временно недоступен. Попробуйте чуть позже.',
  unknown: 'Не удалось получить ответ от DeepSeek. Попробуйте ещё раз.',
};

const ICONS = {
  speaker: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5 6.5 9H3v6h3.5L11 19V5Z" /><path d="M15.5 8.5a5 5 0 0 1 0 7" /><path d="M18 6a8.5 8.5 0 0 1 0 12" /></svg>',
  undo: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 10h9a5 5 0 0 1 0 10H8" /><path d="m8 6-4 4 4 4" /></svg>',
  retry: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.5-5.8" /><path d="M20 4v5h-5" /></svg>',
  spark: '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 3 1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3Z" /><path d="M18.5 15.5 19 17l1.5.5L19 18l-.5 1.5-.5-1.5L16.5 18l1.5-.5.5-1.5Z" /></svg>',
  key: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="15" r="4" /><path d="m11 12 9-9" /><path d="m17 6 2 2" /><path d="m14 9 2 2" /></svg>',
};

/* ===== Состояние модуля ===== */

let refs = null;
let messages = [];
let busy = false;
let lastConfigured = null;
let noteTimer = 0;
let statusOverride = null;
let statusTimer = 0;
const undoSnapshots = new Map();

/* ===== Инициализация ===== */

export function initAssistant() {
  const chat = document.querySelector('#ai-chat');
  if (!chat) return;

  refs = {
    chat,
    status: document.querySelector('#ai-status'),
    chips: document.querySelector('#ai-chips'),
    form: document.querySelector('#ai-composer'),
    input: document.querySelector('#ai-input'),
    send: document.querySelector('#ai-send'),
    clear: document.querySelector('#ai-clear'),
    note: document.querySelector('#ai-note'),
  };

  loadHistory();
  bindEvents();

  lastConfigured = isAssistantConfigured();
  render();
  syncComposer();

  document.addEventListener('aero:ai-status', handleStatusEvent);

  subscribe(() => {
    const configured = isAssistantConfigured();
    if (configured === lastConfigured) return;
    lastConfigured = configured;
    if (configured) messages = messages.filter((message) => message.role !== 'notice');
    render();
    syncComposer();
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) scrollToEnd(false);
  });
}

export function isAssistantConfigured() {
  return Boolean((getState().deepseekApiKey || '').trim());
}

/* ===== Привязка интерфейса ===== */

function bindEvents() {
  refs.form?.addEventListener('submit', (event) => {
    event.preventDefault();
    submitFromComposer();
  });

  refs.input?.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    submitFromComposer();
  });

  refs.input?.addEventListener('input', autoGrow);

  refs.chips?.addEventListener('click', (event) => {
    const chip = event.target.closest('[data-ai-prompt]');
    if (!chip || busy) return;
    if (refs.input) refs.input.value = chip.dataset.aiPrompt ?? '';
    submitFromComposer();
  });

  refs.chat?.addEventListener('click', onChatClick);
  refs.clear?.addEventListener('click', clearChat);
}

function submitFromComposer() {
  if (!refs?.input || busy) return;
  const text = refs.input.value.trim();
  if (!text) return;

  refs.input.value = '';
  autoGrow();
  askAssistant(text);
}

function autoGrow() {
  const input = refs?.input;
  if (!input) return;
  input.style.height = 'auto';
  input.style.height = `${Math.min(input.scrollHeight || 44, 140)}px`;
}

function showNote(text, hold = 4200) {
  const note = refs?.note;
  if (!note) return;
  note.textContent = text;
  window.clearTimeout(noteTimer);
  noteTimer = window.setTimeout(() => {
    note.textContent = DEFAULT_NOTE;
  }, hold);
}

function onChatClick(event) {
  const button = event.target.closest('[data-ai-action]');
  if (!button) return;

  const action = button.dataset.aiAction;
  const message = findMessage(button.dataset.id);

  if (action === 'speak' && message) {
    if (isSpeaking()) {
      stopSpeaking();
      showNote('Озвучка остановлена');
      return;
    }

    const spoken = speak(message.text);
    showNote(spoken ? 'Озвучиваю ответ…' : 'Браузер не поддерживает синтез речи.');
    return;
  }

  if (action === 'undo') {
    undoAssistantChanges(button.dataset.id);
    return;
  }

  if (action === 'retry' && message?.prompt) {
    askAssistant(message.prompt);
    return;
  }

  if (action === 'settings') goToSettings();
}

function goToSettings() {
  window.location.hash = '#settings';
  window.setTimeout(() => {
    document.querySelector('#deepseek-key')?.focus({ preventScroll: true });
  }, 280);
}

function syncComposer() {
  if (!refs) return;

  if (refs.send) {
    refs.send.disabled = busy;
    refs.send.setAttribute('aria-busy', String(busy));
  }

  if (refs.status) {
    const override = statusOverride;
    const configured = isAssistantConfigured();
    const offlineReady = getState().aiOfflineParser !== false;
    const defaultText = busy
      ? 'Думаю…'
      : configured
        ? 'DeepSeek · готов'
        : offlineReady
          ? 'Офлайн-режим готов (добавьте ключ для ИИ)'
          : 'Ключ не задан';

    refs.status.textContent = override?.text ?? defaultText;
    refs.status.classList.toggle('is-error', Boolean(override?.error));
  }
}

/**
 * Голосовой модуль сообщает о проблемах STT через событие `aero:ai-status`:
 * текст временно показывается в бейдже #ai-status и не затирается перерисовкой.
 */
function handleStatusEvent(event) {
  const detail = event?.detail ?? {};
  if (!detail.text) return;

  statusOverride = { text: String(detail.text), error: Boolean(detail.error) };
  window.clearTimeout(statusTimer);
  syncComposer();

  const hold = Number(detail.hold) > 0 ? Number(detail.hold) : 6000;
  statusTimer = window.setTimeout(() => {
    statusOverride = null;
    syncComposer();
  }, hold);
}

/* ===== История чата (localStorage) ===== */

function loadHistory() {
  try {
    const raw = localStorage.getItem(CHAT_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return;

    messages = parsed
      .filter((item) => item && typeof item.text === 'string'
        && (item.role === 'user' || item.role === 'assistant'))
      .map((item) => ({
        id: typeof item.id === 'string' && item.id ? item.id : createMessageId(),
        role: item.role,
        text: String(item.text).slice(0, 4000),
        at: Number(item.at) || Date.now(),
        badges: Array.isArray(item.badges)
          ? item.badges.filter((badge) => typeof badge === 'string').slice(0, 12)
          : [],
        hadChanges: Boolean(item.hadChanges),
        undone: Boolean(item.undone),
        raw: Boolean(item.raw),
        error: Boolean(item.error),
        offline: Boolean(item.offline),
        appliedActions: Array.isArray(item.appliedActions)
          ? item.appliedActions.filter((action) => action && typeof action === 'object').slice(0, MAX_ACTIONS)
          : [],
        prompt: typeof item.prompt === 'string' ? String(item.prompt).slice(0, 1200) : '',
      }))
      .slice(-CHAT_LIMIT);
  } catch (error) {
    console.warn('[ai-assistant] Не удалось прочитать историю чата:', error);
    messages = [];
  }
}

function saveHistory() {
  try {
    const payload = messages
      .filter((message) => message.role === 'user' || message.role === 'assistant')
      .slice(-CHAT_LIMIT)
      .map(({ id, role, text, at, badges, hadChanges, undone, raw, error, offline, appliedActions, prompt }) => ({
        id, role, text, at, badges, hadChanges, undone, raw, error, offline, appliedActions, prompt,
      }));
    localStorage.setItem(CHAT_KEY, JSON.stringify(payload));
  } catch (error) {
    console.warn('[ai-assistant] Не удалось сохранить историю чата:', error);
  }
}

function createMessageId() {
  return `ai_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

function pushMessage(message) {
  const entry = {
    id: createMessageId(),
    at: Date.now(),
    badges: [],
    hadChanges: false,
    undone: false,
    raw: false,
    error: false,
    offline: false,
    appliedActions: [],
    prompt: '',
    ...message,
  };

  messages.push(entry);
  trimMessages();
  return entry;
}

function trimMessages() {
  const regular = messages.filter((message) => message.role !== 'notice');
  if (regular.length <= CHAT_LIMIT) return;

  const outdated = new Set(regular.slice(0, regular.length - CHAT_LIMIT).map((message) => message.id));
  outdated.forEach((id) => undoSnapshots.delete(id));
  messages = messages.filter((message) => !outdated.has(message.id));
}

function findMessage(id) {
  return messages.find((message) => message.id === id) ?? null;
}

function clearChat() {
  const confirmed = messages.length
    ? window.confirm('Очистить историю диалога с ассистентом?')
    : true;
  if (!confirmed) return;

  messages = [];
  undoSnapshots.clear();
  try {
    localStorage.removeItem(CHAT_KEY);
  } catch (error) {
    console.warn('[ai-assistant] Не удалось очистить историю чата:', error);
  }
  render();
  showNote('История чата очищена');
}

/* ===== Рендер ленты диалога ===== */

function render() {
  if (!refs) return;

  const parts = [];

  if (!messages.length) parts.push(emptyStateMarkup());
  messages.forEach((message) => parts.push(messageMarkup(message)));
  if (!isAssistantConfigured()) parts.push(setupCardMarkup(getState().aiOfflineParser !== false));
  if (busy) parts.push(typingMarkup());

  refs.chat.innerHTML = parts.join('');
  scrollToEnd(true);
  syncComposer();
}

function messageMarkup(message) {
  if (message.role === 'notice') return setupCardMarkup(getState().aiOfflineParser !== false);
  if (message.role === 'user') return userMarkup(message);
  return assistantMarkup(message);
}

function userMarkup(message) {
  return `
    <div class="ai-msg ai-msg--user">
      <div class="ai-bubble ai-bubble--user">
        <p class="ai-bubble__text">${escapeHtml(message.text)}</p>
      </div>
    </div>`;
}

function assistantMarkup(message) {
  const canUndo = message.hadChanges && undoSnapshots.has(message.id) && !message.undone;

  const text = message.raw
    ? `<pre class="ai-raw">${escapeHtml(message.text)}</pre>`
    : `<p class="ai-bubble__text">${escapeHtml(message.text)}</p>`;

  const badges = (message.offline || message.badges.length)
    ? `<div class="ai-tags">${[
      message.offline ? '<span class="ai-tag ai-tag--offline">⚡ Офлайн</span>' : '',
      ...message.badges.map((badge) => `<span class="ai-tag">${escapeHtml(badge)}</span>`),
    ].join('')}</div>`
    : '';

  const undoneTag = message.undone
    ? '<div class="ai-tags"><span class="ai-tag ai-tag--muted">↩️ Изменения отменены</span></div>'
    : '';

  const tools = [];

  if (message.text) {
    tools.push(`
      <button type="button" class="ai-tool" data-ai-action="speak" data-id="${escapeHtml(message.id)}">
        ${ICONS.speaker}<span>Озвучить</span>
      </button>`);
  }

  if (canUndo) {
    tools.push(`
      <button type="button" class="ai-tool ai-tool--accent" data-ai-action="undo" data-id="${escapeHtml(message.id)}">
        ${ICONS.undo}<span>Отменить изменения</span>
      </button>`);
  }

  if (message.error && message.prompt) {
    tools.push(`
      <button type="button" class="ai-tool" data-ai-action="retry" data-id="${escapeHtml(message.id)}">
        ${ICONS.retry}<span>Повторить</span>
      </button>`);
  }

  return `
    <div class="ai-msg ai-msg--assistant">
      <div class="ai-bubble${message.error ? ' ai-bubble--error' : ''}">
        ${text}
        ${badges}
        ${undoneTag}
        ${tools.length ? `<div class="ai-tools">${tools.join('')}</div>` : ''}
      </div>
    </div>`;
}

function emptyStateMarkup() {
  return `
    <div class="ai-empty">
      <span class="ai-empty__icon" aria-hidden="true">${ICONS.spark}</span>
      <p class="ai-empty__title">Чем помочь?</p>
      <p class="ai-empty__text">
        Попросите поставить будильник, перенести встречу или рассказать, что ждёт завтра.
        Все изменения применяются к календарю сразу, а кнопка «Отменить изменения» вернёт всё назад.
      </p>
    </div>`;
}

function setupCardMarkup(offlineReady = false) {
  if (offlineReady) {
    return `
    <div class="ai-setup">
      <span class="ai-setup__icon" aria-hidden="true">${ICONS.key}</span>
      <p class="ai-setup__title">Быстрые команды работают без ключа</p>
      <p class="ai-setup__text">
        ⚡ Офлайн-парсер уже включён: таймеры, будильники, простые события, расписание и погода
        выполняются мгновенно, без интернета. Добавьте ключ DeepSeek, чтобы ассистент отвечал
        и на сложные вопросы — переносы, советы и разбор планов.
      </p>
      <button type="button" class="aero-btn aero-btn--accent" data-ai-action="settings">Указать API-ключ в настройках</button>
    </div>`;
  }

  return `
    <div class="ai-setup">
      <span class="ai-setup__icon" aria-hidden="true">${ICONS.key}</span>
      <p class="ai-setup__title">Нужен ключ DeepSeek API</p>
      <p class="ai-setup__text">
        Ассистент обращается к DeepSeek напрямую из вашего браузера. Укажите ключ в настройках —
        он сохранится только в localStorage и никуда больше не отправится.
      </p>
      <button type="button" class="aero-btn aero-btn--accent" data-ai-action="settings">Указать API-ключ в настройках</button>
    </div>`;
}

function typingMarkup() {
  return `
    <div class="ai-msg ai-msg--assistant">
      <div class="ai-bubble ai-bubble--typing">
        <span class="ai-typing">
          <span class="ai-typing__dots" aria-hidden="true"><span></span><span></span><span></span></span>
          Ассистент печатает…
        </span>
      </div>
    </div>`;
}

function scrollToEnd(smooth = true) {
  const chat = refs?.chat;
  if (!chat) return;
  chat.scrollTo({ top: chat.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
}

/* ===== Системный контекст для модели ===== */

function getAiConfig() {
  const state = getState();
  return {
    key: (state.deepseekApiKey || '').trim(),
    baseUrl: normalizeAiBaseUrl(state.aiBaseUrl || DEFAULT_AI_BASE_URL),
    model: normalizeAiModel(state.aiModel || DEFAULT_AI_MODEL),
  };
}

/**
 * Склеивает Base URL и путь эндпоинта без дублей вида `/v1/v1`.
 *   buildApiUrl('https://ai.starimg.ru/v1/', '/chat/completions')
 *     → 'https://ai.starimg.ru/v1/chat/completions'
 * normalizeAiBaseUrl() уже убирает завершающие слэши и хвосты
 * `/chat/completions` и `/models`, поэтому путь добавляется ровно один раз.
 */
export function buildApiUrl(baseUrl, path = '') {
  const base = normalizeAiBaseUrl(baseUrl);
  if (!path) return base;
  const suffix = String(path).startsWith('/') ? String(path) : `/${path}`;
  return `${base}${suffix}`;
}

function readWeatherCache() {
  try {
    const raw = localStorage.getItem(WEATHER_CACHE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed?.data?.current) return parsed.data;
    }
  } catch (error) {
    console.warn('[ai-assistant] Не удалось прочитать кэш погоды:', error);
  }

  const live = getWeather();
  return live?.current ? live : null;
}

function formatTemp(value) {
  const number = Math.round(Number(value));
  if (!Number.isFinite(number)) return '—';
  return number < 0 ? `−${Math.abs(number)}` : String(number);
}

function weekdayShort(iso) {
  return WEEKDAYS_SHORT[(parseISODate(iso).getDay() + 6) % 7];
}

function buildWeatherSummary() {
  const weather = readWeatherCache();
  if (!weather?.current) {
    return 'ПОГОДА: данных нет (город не выбран или прогноз ещё не загружен). Не выдумывай погоду, честно скажи, что данных нет.';
  }

  const current = weather.current;
  const city = weather.city || getState().city.name || 'город не указан';
  const head = `ПОГОДА (${city}, Open-Meteo): сейчас ${formatTemp(current.temp)}°C, ощущается как ${formatTemp(current.feels)}°C, `
    + `${describeWeather(current.code).toLowerCase()}, ветер ${Math.round(Number(current.wind) || 0)} м/с.`;

  const days = Array.isArray(weather.daily) ? weather.daily.slice(0, 7) : [];
  if (!days.length) return head;

  const forecast = days
    .map((day) => `${day.date} (${weekdayShort(day.date)}): ${formatTemp(day.min)}…${formatTemp(day.max)}°C, ${describeWeather(day.code).toLowerCase()}`)
    .join('; ');

  return `${head}\nКраткий прогноз на 7 дней: ${forecast}.`;
}

function buildEventsSummary(state) {
  if (!state.events.length) return 'СОБЫТИЯ И НАПОМИНАНИЯ: список пуст.';

  const sorted = [...state.events].sort((a, b) => `${a.date}${a.time}`.localeCompare(`${b.date}${b.time}`));
  const list = sorted.slice(0, MAX_EVENTS_IN_PROMPT).map((event) => {
    const type = event.type === 'reminder' ? 'напоминание' : 'событие';
    const status = event.completed ? 'выполнено' : 'активно';
    const notes = event.notes ? ` · заметка: ${event.notes}` : '';
    return `- id=${event.id} · ${event.date} ${event.time || 'без времени'} · ${type} · ${status} · ${event.title}${notes}`;
  });

  const hidden = sorted.length - list.length;
  const tail = hidden > 0 ? `\n…и ещё ${hidden} записей (не показаны).` : '';
  return `СОБЫТИЯ И НАПОМИНАНИЯ (${sorted.length}):\n${list.join('\n')}${tail}`;
}

function buildAlarmsSummary(state) {
  if (!state.alarms.length) return 'БУДИЛЬНИКИ: список пуст.';

  const list = state.alarms.slice(0, MAX_ALARMS_IN_PROMPT).map((alarm) => {
    const days = alarm.days.length ? alarm.days.map((day) => WEEKDAYS_SHORT[day - 1]).join(',') : 'нет';
    return `- id=${alarm.id} · ${alarm.time} · ${alarm.label} · дни: ${days} · дата: ${alarm.date || 'нет'} · ${alarm.enabled ? 'включён' : 'выключен'}`;
  });

  const hidden = state.alarms.length - list.length;
  const tail = hidden > 0 ? `\n…и ещё ${hidden} будильников (не показаны).` : '';
  return `БУДИЛЬНИКИ (${state.alarms.length}):\n${list.join('\n')}${tail}`;
}

function pad(value) {
  return String(value).padStart(2, '0');
}

/** Полный системный промпт: правила, JSON-контракт, дата/время, погода, события, будильники. */
function buildSystemPrompt() {
  const state = getState();
  const now = new Date();
  const iso = formatISODate(now);
  const weekday = WEEKDAYS_FULL[(now.getDay() + 6) % 7];
  const time = `${pad(now.getHours())}:${pad(now.getMinutes())}`;

  return [
    'Ты — Aero Calendar, персональный ассистент календаря, напоминаний и будильников.',
    'Ты управляешь данными пользователя ТОЛЬКО через JSON-действия и всегда отвечаешь одним JSON-объектом.',
    '',
    `ТЕКУЩИЙ МОМЕНТ (локальное время пользователя): ${iso}, ${weekday}, ${time}.`,
    'Любые относительные даты и время вычисляй строго от этого момента.',
    '',
    'ФОРМАТ ОТВЕТА — только JSON, без markdown и без текста вокруг:',
    '{ "reply": "естественный лаконичный ответ по-русски", "actions": [ ... ] }',
    'СТРОГО: ответ начинается с "{" и заканчивается "}", без приветствий, пояснений и markdown-блоков до/после объекта.',
    'Каждый ответ — ровно один JSON-объект, даже если модель ошиблась в прошлый раз.',
    '',
    'ПОЛЕ reply:',
    '- 1–3 коротких предложения, пригодных для озвучки голосом;',
    '- без markdown-звёздочек, без списков, без скобок и эмодзи;',
    '- не пересказывай JSON и не называй внутренние идентификаторы.',
    '',
    'ПОЛЕ actions — массив объектов (возможен пустой массив []):',
    '{ "type": "add_event", "data": { "title": "…", "date": "YYYY-MM-DD", "time": "HH:MM или пустая строка", "eventType": "event" | "reminder", "notes": "" } }',
    '{ "type": "update_event", "id": "id существующей записи", "data": { "title": "…", "date": "YYYY-MM-DD", "time": "HH:MM", "notes": "" } }',
    '{ "type": "toggle_event", "id": "…", "completed": true }',
    '{ "type": "delete_event", "id": "…" }',
    '{ "type": "add_alarm", "data": { "time": "HH:MM", "label": "…", "days": [1,2,3,4,5], "date": "YYYY-MM-DD" или null, "melody": "crystal" | "aero" | "soft" | "chime" } }',
    '{ "type": "update_alarm", "id": "…", "data": { "time": "HH:MM", "label": "…", "days": [ ... ], "date": null, "enabled": true } }',
    '{ "type": "toggle_alarm", "id": "…", "enabled": false }',
    '{ "type": "delete_alarm", "id": "…" }',
    '{ "type": "set_timer", "data": { "seconds": 900, "label": "Проверить духовку" } }',
    '{ "type": "navigate_date", "date": "YYYY-MM-DD" }',
    '{ "type": "set_season", "mode": "auto" | "winter" | "spring" | "summer" | "autumn" }',
    '',
    'ЖЁСТКИЕ ПРАВИЛА ДАТ И ВРЕМЕНИ:',
    '- «сегодня» — ровно указанная текущая дата;',
    '- «завтра» — текущая дата + 1 день, «послезавтра» — +2 дня, «вчера» — −1 день;',
    '- «через 2 часа», «через 30 минут» — прибавь к текущему времени; если результат перешёл через полночь, дата сдвигается на следующий день;',
    '- «в следующий понедельник», «в пятницу» — ближайший будущий день недели; если это сегодняшний день недели, бери следующую неделю;',
    '- «через неделю» — +7 дней, «через месяц» — тот же день следующего месяца;',
    '- «утром» — 09:00, «днём» — 13:00, «вечером» — 18:00, если время не названо точнее;',
    '- «в 7 утра» — 07:00, «в 8 вечера» — 20:00, «в половине восьмого» — 07:30;',
    '- если для события время не названо, ставь пустую строку; для будильника время обязательно;',
    '- дни недели: 1 — понедельник, 2 — вторник, 3 — среда, 4 — четверг, 5 — пятница, 6 — суббота, 7 — воскресенье;',
    '- «по будням» — days [1,2,3,4,5]; «каждый день» — days [1,2,3,4,5,6,7];',
    '',
    'ПРАВИЛА ДАННЫХ:',
    '- Никогда не выдумывай id: для update, toggle и delete бери только id из списков ниже;',
    '- НИКОГДА не пиши «Таймер запущен», «Будильник поставлен», «Удалил» и подобное, если в actions нет соответствующего действия;',
    '- Если подходящей записи нет, ничего не удаляй и не меняй — объясни это в reply, actions оставь пустым;',
    '- Для будильника либо дни повторения (days), либо конкретная дата (date): если заданы дни, date = null;',
    '- Мелодии: crystal (хрустальный звон), aero (утренний), soft (мягкий аккорд), chime (чёткий сигнал);',
    '- Создавай действия только по прямой просьбе пользователя, не «на будущее».',
    '',
    'ПРАВИЛА ТАЙМЕРОВ (действие set_timer):',
    '- «поставь таймер на 15 минут», «засеки 15 минут», «таймер на 1 час 30 минут» → set_timer;',
    '- если единицы не названы («поставь таймер на 15», «засеки 20»), для чисел 1–120 считай минуты и НЕ переспрашивай;',
    '- seconds — целое число секунд от 1 до 86400: 1 минута = 60, 1 час = 3600;',
    '- label — короткое описание из фразы пользователя («проверить духовку»), без кавычек и эмодзи;',
    '- таймер — это не будильник и не напоминание: не дублируй его через add_alarm или add_event.',
    '',
    'ПОВЕДЕНИЕ:',
    '- Если пользователь просто спрашивает про расписание, погоду или советует — actions: [] и reply строго по реальным данным ниже;',
    '- Не придумывай события, погоду, температуры и даты; если данных нет, честно скажи об этом;',
    '- Если нужно уточнение, задай вопрос в reply и верни actions: [];',
    '- «перенеси это на час позже» и «удали последний» — опирайся на последние сообщения диалога и списки ниже;',
    '- «разгрузи планы» — предложи конкретный перенос через update_event или обозначь приоритеты в reply и добавь navigate_date при переходе к другому дню.',
    '',
    `СЕГОДНЯ: ${iso} (${weekday}), текущее время ${time}.`,
    '',
    buildWeatherSummary(),
    '',
    buildEventsSummary(state),
    '',
    buildAlarmsSummary(state),
  ].join('\n');
}

/* ===== Диалог и парсинг ответа ===== */

/** Последние 10 сообщений диалога для контекста модели. */
function buildApiHistory() {
  return messages
    .filter((message) => (message.role === 'user' || message.role === 'assistant')
      && message.text
      && !message.error
      && !message.raw)
    .slice(-API_HISTORY_LIMIT)
    .map((message) => {
      if (message.role !== 'assistant') {
        return { role: 'user', content: message.text };
      }

      // Прошлые ответы ассистента ВСЕГДА уходят как валидный JSON-контракт:
      // голый текст в истории учит прокси отвечать обычным текстом со 2-го раза.
      return {
        role: 'assistant',
        content: JSON.stringify({
          reply: message.text,
          actions: Array.isArray(message.appliedActions) ? message.appliedActions : [],
        }),
      };
    });
}

/** Достаёт JSON из ответа модели: поддерживает JSON-обёртки и мусор вокруг объекта. */
function extractJson(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return null;

  const candidates = [];
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) candidates.push(fenced[1].trim());
  candidates.push(text);

  const first = text.indexOf('{');
  const last = text.lastIndexOf('}');
  if (first >= 0 && last > first) candidates.push(text.slice(first, last + 1));

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch (error) {
      // пробуем следующий вариант
    }
  }
  return null;
}

function validDate(value) {
  if (typeof value !== 'string' || !ISO_DATE_RE.test(value)) return false;
  return formatISODate(parseISODate(value)) === value;
}

function validTime(value) {
  return typeof value === 'string' && TIME_RE.test(value);
}

function clampText(value, max) {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, max);
}

function normalizeDays(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map(Number).filter((day) => Number.isInteger(day) && day >= 1 && day <= 7))]
    .sort((a, b) => a - b);
}

function mapMelody(value) {
  const key = typeof value === 'string' ? value.trim().toLowerCase() : '';
  const melody = MELODY_ALIASES[key];
  return ALARM_MELODY_IDS.includes(melody) ? melody : 'crystal';
}

function sanitizeReply(value) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/\*\*/g, '')
    .replace(/[*_`#>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 900);
}

function readActionId(raw, data) {
  const value = raw?.id ?? data?.id;
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Валидирует действия модели. Всё, что не соответствует контракту,
 * отбрасывается до записи в state.js — календарь нельзя «сломать» ответом ИИ.
 */
function validateActions(rawActions) {
  if (!Array.isArray(rawActions)) return [];

  const state = getState();
  const eventIds = new Set(state.events.map((event) => event.id));
  const alarmIds = new Set(state.alarms.map((alarm) => alarm.id));
  const result = [];

  for (const raw of rawActions.slice(0, MAX_ACTIONS)) {
    if (!raw || typeof raw !== 'object') continue;

    const type = typeof raw.type === 'string' ? raw.type.trim() : '';
    const data = raw.data && typeof raw.data === 'object' ? raw.data : {};

    if (type === 'add_event') {
      const title = clampText(data.title, 120);
      if (!title || !validDate(data.date)) continue;
      result.push({
        type,
        data: {
          title,
          date: data.date,
          time: validTime(data.time) ? data.time : '',
          type: data.eventType === 'reminder' ? 'reminder' : 'event',
          notes: clampText(data.notes, 500),
        },
      });
      continue;
    }

    if (type === 'update_event') {
      const id = readActionId(raw, data);
      if (!eventIds.has(id)) continue;

      const patch = {};
      if (clampText(data.title, 120)) patch.title = clampText(data.title, 120);
      if (validDate(data.date)) patch.date = data.date;
      if (typeof data.time === 'string') patch.time = validTime(data.time) ? data.time : '';
      if (typeof data.notes === 'string') patch.notes = clampText(data.notes, 500);
      if (typeof data.eventType === 'string') patch.type = data.eventType === 'reminder' ? 'reminder' : 'event';
      if (!Object.keys(patch).length) continue;

      result.push({ type, id, data: patch });
      continue;
    }

    if (type === 'toggle_event') {
      const id = readActionId(raw, data);
      if (!eventIds.has(id)) continue;
      result.push({ type, id, completed: typeof raw.completed === 'boolean' ? raw.completed : true });
      continue;
    }

    if (type === 'delete_event') {
      const id = readActionId(raw, data);
      if (!eventIds.has(id)) continue;
      result.push({ type, id });
      continue;
    }

    if (type === 'add_alarm') {
      if (!validTime(data.time)) continue;

      const days = normalizeDays(data.days);
      result.push({
        type,
        data: {
          time: data.time,
          label: clampText(data.label, 60) || 'Будильник',
          days,
          date: days.length ? null : (validDate(data.date) ? data.date : null),
          melody: mapMelody(data.melody),
          enabled: typeof data.enabled === 'boolean' ? data.enabled : true,
        },
      });
      continue;
    }

    if (type === 'update_alarm') {
      const id = readActionId(raw, data);
      if (!alarmIds.has(id)) continue;

      const patch = {};
      if (validTime(data.time)) patch.time = data.time;
      if (clampText(data.label, 60)) patch.label = clampText(data.label, 60);
      if (Array.isArray(data.days)) {
        const days = normalizeDays(data.days);
        patch.days = days;
        patch.date = days.length ? null : (validDate(data.date) ? data.date : null);
      } else if (validDate(data.date)) {
        patch.date = data.date;
      }
      if (typeof data.melody === 'string') patch.melody = mapMelody(data.melody);
      if (typeof data.enabled === 'boolean') patch.enabled = data.enabled;
      if (!Object.keys(patch).length) continue;

      result.push({ type, id, data: patch });
      continue;
    }

    if (type === 'toggle_alarm') {
      const id = readActionId(raw, data);
      if (!alarmIds.has(id)) continue;
      result.push({ type, id, enabled: typeof raw.enabled === 'boolean' ? raw.enabled : true });
      continue;
    }

    if (type === 'delete_alarm') {
      const id = readActionId(raw, data);
      if (!alarmIds.has(id)) continue;
      result.push({ type, id });
      continue;
    }

    if (type === 'navigate_date') {
      const date = raw.date ?? data.date;
      if (!validDate(date)) continue;
      result.push({ type, date });
      continue;
    }

    if (type === 'set_timer') {
      const rawSeconds = data.seconds ?? raw.seconds;
      const rawMinutes = data.minutes ?? raw.minutes;
      if (rawSeconds === undefined && rawMinutes === undefined) continue;

      const seconds = Math.round(rawSeconds !== undefined ? Number(rawSeconds) : Number(rawMinutes) * 60);
      if (!Number.isInteger(seconds) || seconds < 1 || seconds > 86400) continue;

      result.push({
        type,
        data: {
          seconds,
          label: clampText(data.label ?? raw.label, 80) || 'Таймер',
        },
      });
      continue;
    }

    if (type === 'set_season') {
      const mode = typeof raw.mode === 'string' ? raw.mode.trim() : data.mode;
      if (!SEASON_MODES.includes(mode)) continue;
      result.push({ type, mode });
    }
  }

  return result;
}

/* ===== Применение действий и откат ===== */

function captureSnapshot() {
  const state = getState();
  return {
    events: JSON.parse(JSON.stringify(state.events)),
    alarms: JSON.parse(JSON.stringify(state.alarms)),
  };
}

function daysLabel(days) {
  if (!days.length) return '';
  if (days.length === 7) return 'каждый день';
  if (days.length === 5 && [1, 2, 3, 4, 5].every((day) => days.includes(day))) return 'Пн–Пт';
  if (days.length === 2 && days.includes(6) && days.includes(7)) return 'Сб–Вс';
  return days.map((day) => WEEKDAYS_SHORT[day - 1]).join(', ');
}

function humanDate(iso) {
  const date = parseISODate(iso);
  return `${date.getDate()} ${MONTHS_GENITIVE[date.getMonth()]}`;
}

function alarmSchedule(alarm) {
  if (alarm.days?.length) return daysLabel(alarm.days);
  if (alarm.date) return humanDate(alarm.date);
  return 'каждый день';
}

/**
 * Применяет валидированные действия через методы state.js.
 * Возвращает бейджи для пузыря ответа и количество изменений данных.
 * Асинхронная из-за таймеров: на Android они уходят в системные «Часы».
 */
async function applyActions(actions) {
  const badges = [];
  let changes = 0;

  for (const action of actions) {
    if (action.type === 'add_event') {
      const event = addEvent(action.data);
      const prefix = event.type === 'reminder' ? '📌 Напоминание' : '📅 Событие';
      badges.push(`${prefix} ${event.date} ${event.time || '(без времени)'} · ${event.title}`);
      changes += 1;
      continue;
    }

    if (action.type === 'update_event') {
      const existing = getState().events.find((event) => event.id === action.id);
      if (!existing) continue;
      updateEvent(action.id, action.data);

      const date = action.data.date ?? existing.date;
      const time = action.data.time !== undefined ? action.data.time : existing.time;
      badges.push(`✏️ Изменено: ${action.data.title || existing.title} · ${date} ${time || '(без времени)'}`);
      changes += 1;
      continue;
    }

    if (action.type === 'toggle_event') {
      const existing = getState().events.find((event) => event.id === action.id);
      if (!existing) continue;
      updateEvent(action.id, { completed: action.completed });
      badges.push(action.completed
        ? `✅ Выполнено: ${existing.title}`
        : `↩️ Возвращено в план: ${existing.title}`);
      changes += 1;
      continue;
    }

    if (action.type === 'delete_event') {
      const existing = getState().events.find((event) => event.id === action.id);
      if (!existing) continue;
      removeEvent(action.id);
      badges.push(`🗑️ Удалено: ${existing.title}`);
      changes += 1;
      continue;
    }

    if (action.type === 'add_alarm') {
      const alarm = addAlarm(action.data);
      const label = alarm.label && alarm.label !== 'Будильник' ? ` · ${alarm.label}` : '';
      badges.push(`⏰ Будильник ${alarm.time} · ${alarmSchedule(alarm)}${label}`);
      changes += 1;
      continue;
    }

    if (action.type === 'update_alarm') {
      const existing = getState().alarms.find((alarm) => alarm.id === action.id);
      if (!existing) continue;
      updateAlarm(action.id, action.data);

      const merged = { ...existing, ...action.data };
      badges.push(`✏️ Будильник ${merged.time} · ${alarmSchedule(merged)}`);
      changes += 1;
      continue;
    }

    if (action.type === 'toggle_alarm') {
      const existing = getState().alarms.find((alarm) => alarm.id === action.id);
      if (!existing) continue;
      updateAlarm(action.id, { enabled: action.enabled });
      badges.push(action.enabled
        ? `🔔 Будильник включён: ${existing.time}`
        : `🔕 Будильник выключен: ${existing.time}`);
      changes += 1;
      continue;
    }

    if (action.type === 'delete_alarm') {
      const existing = getState().alarms.find((alarm) => alarm.id === action.id);
      if (!existing) continue;
      removeAlarm(action.id);
      badges.push(`🗑️ Будильник удалён: ${existing.time} · ${existing.label}`);
      changes += 1;
      continue;
    }

    if (action.type === 'set_timer') {
      const started = await startTimer({
        seconds: action.data.seconds,
        label: action.data.label,
      });
      const note = action.data.label && action.data.label !== 'Таймер' ? ` · ${action.data.label}` : '';
      badges.push(started.ok
        ? `⏱ Таймер ${formatTimerDuration(action.data.seconds)}${note}`
        : '⚠️ Не удалось запустить таймер');
      continue;
    }

    if (action.type === 'navigate_date') {
      setSelectedDate(action.date);
      badges.push(`🗓 Открыт день ${humanDate(action.date)}`);
      continue;
    }

    if (action.type === 'set_season') {
      setSeasonMode(action.mode);
      badges.push(`🎨 Сезон: ${SEASON_TITLES[action.mode] ?? action.mode}`);
    }
  }

  return { badges, changes };
}

/** Возвращает события и будильники к снимку, сделанному перед действиями ИИ. */
export function undoAssistantChanges(messageId) {
  const snapshot = undoSnapshots.get(messageId);
  if (!snapshot) return false;

  restoreEventsAndAlarms(snapshot);
  undoSnapshots.delete(messageId);

  const message = findMessage(messageId);
  if (message) message.undone = true;

  saveHistory();
  render();
  showNote('Изменения ассистента отменены');
  return true;
}

/* ===== Офлайн-слой: быстрые команды без сети и ключа ===== */

/** Контекст для локального парсера: время, события, будильники и кэш погоды. */
function buildLocalContext() {
  const state = getState();
  return {
    now: new Date(),
    events: state.events,
    alarms: state.alarms,
    weather: readWeatherCache(),
    cityName: state.city?.name ?? '',
  };
}

/**
 * Действия локального парсера приводим к внутреннему контракту приложения:
 * add_event получает eventType из флага reminder, остальное уже совпадает.
 */
function prepareLocalActions(actions) {
  if (!Array.isArray(actions)) return [];
  return actions.map((action) => {
    if (!action || typeof action !== 'object') return action;
    if (action.type !== 'add_event') return action;

    const data = action.data && typeof action.data === 'object' ? action.data : {};
    return {
      type: 'add_event',
      data: { ...data, eventType: data.reminder ? 'reminder' : 'event' },
    };
  });
}

/** Системные команды: «Часы» Android, переход в календарь, смена сезона. */
async function runUiAction(uiAction) {
  if (!uiAction || typeof uiAction !== 'object') return '';

  if (uiAction.type === 'open_system_alarms') {
    try {
      await openSystemAlarms();
    } catch (error) {
      console.warn('[ai-assistant] Не удалось открыть системные «Часы»:', error);
    }
    return '🕒 Открыты системные «Часы»';
  }

  if (uiAction.type === 'navigate') {
    const hash = typeof uiAction.payload?.hash === 'string' ? uiAction.payload.hash : '#calendar';
    if (typeof window !== 'undefined' && window.location) window.location.hash = hash;
    return '🗓 Открыт календарь';
  }

  if (uiAction.type === 'set_season') {
    const mode = SEASON_MODES.includes(uiAction.payload?.mode) ? uiAction.payload.mode : 'auto';
    setSeasonMode(mode);
    return `🎨 Сезон: ${SEASON_TITLES[mode] ?? mode}`;
  }

  return '';
}

/**
 * Применяет разобранную офлайн-команду: те же исполнители, что у ИИ,
 * поэтому таймеры и будильники уходят в alarms.js → SystemAlarmPlugin,
 * события — в state.js, а «Отменить изменения» работает так же.
 */
async function applyLocalResult(result, prompt, { fromVoice = false } = {}) {
  const snapshot = captureSnapshot();
  const actions = validateActions(prepareLocalActions(result.actions));
  const applied = actions.length ? await applyActions(actions) : { badges: [], changes: 0 };
  const uiBadge = await runUiAction(result.uiAction);

  const badges = [...(uiBadge ? [uiBadge] : []), ...applied.badges];
  const reply = sanitizeReply(result.reply) || 'Готово.';

  const entry = pushMessage({
    role: 'assistant',
    text: reply,
    badges,
    hadChanges: applied.changes > 0,
    appliedActions: actions,
    prompt,
    offline: true,
  });

  if (applied.changes > 0) undoSnapshots.set(entry.id, snapshot);

  saveHistory();
  render();

  if (getState().aiAutoSpeak || fromVoice) speak(reply);

  return {
    ok: true,
    offline: true,
    intent: result.intent ?? '',
    reply,
    actions,
    changes: applied.changes,
    badges,
    messageId: entry.id,
  };
}

/* ===== Запрос к DeepSeek и главная функция ассистента ===== */

function errorCodeForStatus(status) {
  if (status === 401) return 'unauthorized';
  if (status === 402) return 'payment';
  if (status === 429) return 'rate-limit';
  if (status === 400 || status === 422) return 'bad-request';
  if (status >= 500) return 'server';
  return 'unknown';
}

async function requestCompletion(prompt, config, history, extraMessages = []) {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT);

  try {
    const response = await fetch(buildApiUrl(config.baseUrl, '/chat/completions'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.key}`,
      },
      body: JSON.stringify({
        model: config.model,
        messages: [
          { role: 'system', content: buildSystemPrompt() },
          ...history,
          { role: 'user', content: prompt },
          ...extraMessages,
        ],
        response_format: { type: 'json_object' },
        temperature: 0.3,
        stream: false,
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      console.warn(`[ai-assistant] DeepSeek HTTP ${response.status}`);
      return { error: errorCodeForStatus(response.status), status: response.status };
    }

    const data = await response.json();
    const content = data?.choices?.[0]?.message?.content;
    return { content: typeof content === 'string' ? content : '' };
  } catch (error) {
    const code = error?.name === 'AbortError' ? 'timeout' : 'network';
    console.warn('[ai-assistant] Ошибка запроса к DeepSeek:', error);
    return { error: code };
  } finally {
    window.clearTimeout(timeout);
  }
}

/**
 * Главная точка входа: чат и голосовой модуль Этапа 4.
 *   const { reply } = await askAssistant(text, { fromVoice: true });
 * Возвращает текст ответа, применённые действия и их бейджи.
 */
export async function askAssistant(text, { fromVoice = false, forceAi = false } = {}) {
  const prompt = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!prompt) {
    return { ok: false, reply: '', actions: [], changes: 0, badges: [], error: 'empty' };
  }

  // Офлайн-слой: до проверки ключа и до сети. Работает без интернета и без API.
  if (getState().aiOfflineParser !== false && !forceAi) {
    let local = null;
    try {
      local = parseLocalCommand(prompt, buildLocalContext());
    } catch (error) {
      console.warn('[ai-assistant] Офлайн-парсер не смог разобрать фразу:', error);
      local = null;
    }

    if (local?.matched) {
      pushMessage({ role: 'user', text: prompt, fromVoice });
      saveHistory();
      render();
      return await applyLocalResult(local, prompt, { fromVoice });
    }
  }

  const history = buildApiHistory();
  const snapshot = captureSnapshot();
  const config = getAiConfig();

  pushMessage({ role: 'user', text: prompt, fromVoice });
  saveHistory();
  render();

  if (!config.key) {
    // Подсказка-карточка «Указать API-ключ в настройках» появляется в render().
    return { ok: false, reply: '', actions: [], changes: 0, badges: [], error: 'no-key' };
  }

  busy = true;
  render();

  let response;
  try {
    response = await requestCompletion(prompt, config, history);
  } catch (error) {
    console.warn('[ai-assistant] Непредвиденная ошибка запроса:', error);
    response = { error: 'unknown' };
  }

  let payload = response.error ? null : extractJson(response.content);

  // Один тихий повтор: OpenAI-совместимые прокси иногда отвечают обычным текстом
  if (!response.error && !payload) {
    try {
      const retry = await requestCompletion(prompt, config, history, [
        { role: 'user', content: JSON_RETRY_HINT },
      ]);
      if (!retry.error) payload = extractJson(retry.content);
    } catch (error) {
      console.warn('[ai-assistant] Повторный запрос JSON не удался:', error);
    }
  }

  busy = false;

  if (response.error) {
    const message = ERROR_MESSAGES[response.error] ?? ERROR_MESSAGES.unknown;
    pushMessage({ role: 'assistant', text: message, error: true, prompt });
    saveHistory();
    render();
    return { ok: false, reply: message, actions: [], changes: 0, badges: [], error: response.error };
  }

  if (!payload) {
    const rawText = String(response.content ?? '').trim() || 'Модель вернула пустой ответ.';
    pushMessage({ role: 'assistant', text: rawText, raw: true, error: true, prompt });
    saveHistory();
    render();

    // Сбой формата не должен «глотать» озвучку ответа
    if (getState().aiAutoSpeak || fromVoice) speak(rawText);

    return { ok: false, reply: rawText, actions: [], changes: 0, badges: [], error: 'parse' };
  }

  const reply = sanitizeReply(payload.reply) || 'Готово.';
  const actions = validateActions(payload.actions);
  const applied = actions.length ? await applyActions(actions) : { badges: [], changes: 0 };

  const entry = pushMessage({
    role: 'assistant',
    text: reply,
    badges: applied.badges,
    hadChanges: applied.changes > 0,
    appliedActions: actions,
    prompt,
  });

  if (applied.changes > 0) undoSnapshots.set(entry.id, snapshot);

  saveHistory();
  render();

  if (getState().aiAutoSpeak || fromVoice) speak(reply);

  return {
    ok: true,
    reply,
    actions,
    changes: applied.changes,
    badges: applied.badges,
    messageId: entry.id,
  };
}

/* ===== Проверка подключения (Настройки) ===== */

/**
 * Лёгкий POST /chat/completions для OpenAI-совместимых прокси,
 * которые не поддерживают GET /models (отвечают 404 или 405).
 */
async function probeCompletion(config, signal) {
  try {
    const response = await fetch(buildApiUrl(config.baseUrl, '/chat/completions'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.key}`,
      },
      body: JSON.stringify({
        model: config.model,
        messages: [{ role: 'user', content: 'ping' }],
        max_tokens: 5,
        temperature: 0,
        stream: false,
      }),
      signal,
    });

    if (!response.ok) {
      return { ok: false, message: ERROR_MESSAGES[errorCodeForStatus(response.status)] ?? ERROR_MESSAGES.unknown };
    }

    return {
      ok: true,
      message: `Подключение работает · модель ${config.model} ответила на тестовый запрос`,
    };
  } catch (error) {
    return {
      ok: false,
      message: error?.name === 'AbortError'
        ? 'Сервер не ответил за 20 секунд. Проверьте соединение и Base URL.'
        : 'Не удалось связаться с сервером. Проверьте интернет и Base URL.',
    };
  }
}

export async function checkConnection() {
  const config = getAiConfig();
  if (!config.key) return { ok: false, message: 'Сначала укажите ключ DeepSeek API.' };

  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 20000);

  try {
    const response = await fetch(buildApiUrl(config.baseUrl, '/models'), {
      method: 'GET',
      headers: { Authorization: `Bearer ${config.key}` },
      signal: controller.signal,
    });

    // Некоторые шлюзы не отдают список моделей: проверяем подключение мини-запросом.
    if (response.status === 404 || response.status === 405) {
      return await probeCompletion(config, controller.signal);
    }

    if (!response.ok) {
      return { ok: false, message: ERROR_MESSAGES[errorCodeForStatus(response.status)] ?? ERROR_MESSAGES.unknown };
    }

    let models = '';
    try {
      const data = await response.json();
      if (Array.isArray(data?.data)) {
        models = data.data
          .map((item) => item?.id)
          .filter((id) => typeof id === 'string')
          .slice(0, 3)
          .join(', ');
      }
    } catch (error) {
      // тело ответа не критично для проверки
    }

    return {
      ok: true,
      message: models
        ? `Подключение работает · доступны модели: ${models}`
        : 'Подключение к DeepSeek работает',
    };
  } catch (error) {
    return {
      ok: false,
      message: error?.name === 'AbortError'
        ? 'DeepSeek не ответил за 20 секунд. Проверьте соединение и Base URL.'
        : 'Не удалось связаться с DeepSeek. Проверьте интернет и Base URL.',
    };
  } finally {
    window.clearTimeout(timeout);
  }
}

/* ===== Вспомогательные функции ===== */

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[character]));
}









