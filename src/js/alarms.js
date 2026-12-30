/**
 * alarms.js — будильники, напоминания и синтезатор сигналов на Web Audio.
 * Полноценный UI, фоновый тикер, защита от повторного срабатывания,
 * полноэкранный Aero-оверлей и задел под Capacitor Local Notifications.
 */

import {
  addAlarm,
  formatISODate,
  getState,
  parseISODate,
  removeAlarm,
  subscribe,
  todayISO,
  updateAlarm,
  updateEvent,
} from './state.js';
import { closeModal, openModal } from './modal.js';
import {
  SYSTEM_ALARM_WEB_REASON,
  isSystemAlarmSupported,
  openSystemAlarms,
  openSystemTimers,
  pingSystemAlarm,
  setSystemAlarm,
  setSystemTimer,
} from './system-alarm.js';

export const ALARM_MELODIES = [
  { id: 'crystal', title: 'Хрустальный звон' },
  { id: 'aero', title: 'Утренний Aero' },
  { id: 'soft', title: 'Мягкий аккорд' },
  { id: 'chime', title: 'Чёткий сигнал' },
];

const MELODY_TITLES = Object.fromEntries(ALARM_MELODIES.map((melody) => [melody.id, melody.title]));
const REMINDER_MELODY = 'chime';

/* ===== Нативные уведомления (Capacitor, этап 5) ===== */

const NATIVE_CHANNEL_ID = 'aero_alarms';
const NATIVE_SYNC_DEBOUNCE = 300;
const MAX_NOTIFICATION_ID = 2147483647;

const WEEKDAYS = [
  { num: 1, short: 'Пн', full: 'понедельник' },
  { num: 2, short: 'Вт', full: 'вторник' },
  { num: 3, short: 'Ср', full: 'среда' },
  { num: 4, short: 'Чт', full: 'четверг' },
  { num: 5, short: 'Пт', full: 'пятница' },
  { num: 6, short: 'Сб', full: 'суббота' },
  { num: 7, short: 'Вс', full: 'воскресенье' },
];

const WEEKDAY_BY_NUM = Object.fromEntries(WEEKDAYS.map((day) => [day.num, day]));

const ICONS = {
  plus: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>',
  trash: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18" /><path d="M8 6V4h8v2" /><path d="M6 6l1 14h10l1-14" /><path d="M10 11v5M14 11v5" /></svg>',
  bell: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 8a6 6 0 1 0-12 0c0 7-3 8-3 8h18s-3-1-3-8" /><path d="M10.3 21a2 2 0 0 0 3.4 0" /></svg>',
  play: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 4.5v15l12-7.5-12-7.5Z" /></svg>',
  bellLarge: '<svg viewBox="0 0 24 24" width="42" height="42" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 8a6 6 0 1 0-12 0c0 7-3 8-3 8h18s-3-1-3-8" /><path d="M10.3 21a2 2 0 0 0 3.4 0" /></svg>',
  timer: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="13" r="8" /><path d="M12 9v4l2.5 2" /><path d="M9 2h6" /></svg>',
  clock: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>',
};

/* ===== Мелодии: ноты, длительности, громкость ===== */

const MELODY_NOTES = {
  crystal: {
    loop: 5,
    notes: [
      { t: 0, f: 1318.51, d: 1.6, g: 0.16, w: 'sine' },
      { t: 0.35, f: 1567.98, d: 1.5, g: 0.13, w: 'sine' },
      { t: 0.7, f: 1975.53, d: 1.7, g: 0.11, w: 'sine' },
      { t: 1.05, f: 2637.02, d: 1.9, g: 0.08, w: 'sine' },
      { t: 2.6, f: 1760, d: 1.8, g: 0.1, w: 'sine' },
      { t: 2.95, f: 2093, d: 1.8, g: 0.08, w: 'sine' },
    ],
  },
  aero: {
    loop: 6,
    notes: [
      { t: 0, f: 261.63, d: 5.6, g: 0.06, w: 'triangle' },
      { t: 0, f: 329.63, d: 5.6, g: 0.05, w: 'triangle' },
      { t: 0, f: 392, d: 5.6, g: 0.045, w: 'triangle' },
      { t: 0.4, f: 783.99, d: 1.1, g: 0.1, w: 'sine' },
      { t: 1.5, f: 659.25, d: 1.1, g: 0.1, w: 'sine' },
      { t: 2.6, f: 880, d: 1.1, g: 0.1, w: 'sine' },
      { t: 3.7, f: 659.25, d: 1.4, g: 0.09, w: 'sine' },
    ],
  },
  soft: {
    loop: 6,
    notes: [
      { t: 0, f: 261.63, d: 5.4, g: 0.08, w: 'sine' },
      { t: 0.15, f: 329.63, d: 5.2, g: 0.06, w: 'sine' },
      { t: 0.3, f: 392, d: 5, g: 0.05, w: 'sine' },
      { t: 0.45, f: 493.88, d: 4.8, g: 0.045, w: 'sine' },
      { t: 3.2, f: 523.25, d: 2.2, g: 0.05, w: 'sine' },
    ],
  },
  chime: {
    loop: 4,
    notes: [
      { t: 0, f: 880, d: 0.18, g: 0.16, w: 'triangle' },
      { t: 0.22, f: 1174.66, d: 0.18, g: 0.14, w: 'triangle' },
      { t: 0.44, f: 880, d: 0.18, g: 0.12, w: 'triangle' },
      { t: 1.6, f: 880, d: 0.18, g: 0.16, w: 'triangle' },
      { t: 1.82, f: 1174.66, d: 0.18, g: 0.14, w: 'triangle' },
      { t: 2.04, f: 880, d: 0.18, g: 0.12, w: 'triangle' },
    ],
  },
};

/* ===== Состояние модуля ===== */

let root = null;
let overlay = null;
let activeTrigger = null;
let tickerId = 0;
let audioContext = null;
let currentSound = null;
let audioUnlockBound = false;
let lastDateKey = '';

let nativeSyncTimer = 0;
let nativeChannelReady = false;
let nativeActionBound = false;
let localNotificationsPromise = null;

const snoozes = new Map();
const fired = new Map();

/* ===== Таймеры и системные «Часы» Android ===== */

const MAX_TIMER_SECONDS = 86400;
const SYSTEM_ALARM_HINT_HOLD = 12000;

/** Активные таймеры: локальный обратный отсчёт и отправленные в «Часы». */
const timers = new Map();
/** id будильников, реально отправленных в системные «Часы» в этой сессии. */
const systemAlarmIds = new Set();
/** Debounce отправки в «Часы», чтобы пачка правок не плодила дубли. */
const systemPushTimers = new Map();

const TIMER_PRESETS = [
  { minutes: 1, title: '1 мин' },
  { minutes: 5, title: '5 мин' },
  { minutes: 10, title: '10 мин' },
  { minutes: 15, title: '15 мин' },
  { minutes: 30, title: '30 мин' },
  { minutes: 60, title: '1 час' },
];

let timerSeq = 0;
let timerTickerId = 0;
let clockHintEl = null;
let clockHintTimer = 0;

/** Заметный статус-баннер вверху вкладки «Будильники» (ход операции и текст ошибки). */
let alarmStatus = null;
let alarmStatusTimer = 0;

/* Нативные уведомления Android: бейдж шапки и статус Capacitor */
const ALARMS_BADGE_ID = 'alarms-badge';
let nativeNotificationsCache = {
  label: 'Проверяем…',
  disabled: true,
  granted: false,
};

/* ===== Инициализация и список ===== */

export function initAlarms() {
  root = document.querySelector('#alarms-content');
  if (!root) return;

  bindAudioUnlock();
  bindRootEvents();

  subscribe((state, meta) => {
    render();
    scheduleNativeSync();
    handleSystemClockChanges(state, meta);
  });

  render();
  startAlarmEngine();
  syncNativeAlarms(getState().alarms, collectReminders());

  // Диагностика: сразу видно в logcat, зарегистрирован ли Java-плагин SystemAlarm
  if (isSystemAlarmSupported()) {
    void pingSystemAlarm().then((result) => {
      if (result.ok) console.info('[alarms]', result.reason);
      else console.warn('[alarms] Плагин «Часы» недоступен:', result.reason);
    });
  }

  // Android: статус уведомлений берём у Capacitor, браузерные плашки не показываем
  if (isNativePlatform()) {
    void refreshNativeNotificationState();
  }
}

/** Debounce ~300 мс: правки будильников пачкой не плодят дубли уведомлений. */
function scheduleNativeSync() {
  window.clearTimeout(nativeSyncTimer);
  nativeSyncTimer = window.setTimeout(() => {
    syncNativeAlarms(getState().alarms, collectReminders());
  }, NATIVE_SYNC_DEBOUNCE);
}

function bindRootEvents() {
  root.addEventListener('click', (event) => {
    const action = event.target.closest('[data-action]');
    if (!action) return;

    const { action: name, id } = action.dataset;

    if (name === 'add') {
      openAlarmModal();
      return;
    }
    if (name === 'notify') {
      void requestNotificationPermission();
      return;
    }
    if (name === 'timer') {
      event.stopPropagation();
      showAlarmStatus('Открываю таймер…');
      openTimerModal();
      return;
    }
    if (name === 'clock') {
      event.stopPropagation();
      void handleSystemAlarmsOpen();
      return;
    }
    if (name === 'timers') {
      event.stopPropagation();
      void handleSystemTimersOpen();
      return;
    }
    if (name === 'timer-cancel' && id) {
      event.stopPropagation();
      cancelTimer(id);
      return;
    }
    if (!id) return;

    if (name === 'edit') openAlarmModal(id);
    if (name === 'toggle') toggleAlarm(id);
    if (name === 'delete') deleteAlarm(id);
    if (name === 'system') {
      event.stopPropagation();
      void handleAlarmToClock(id);
    }
  });
}

/**
 * Подпись пустой карточки будильников. Честно сообщаем, куда уйдёт первый
 * будильник: в нативном Android-приложении с включёнными системными «Часами»
 * он передаётся в «Часы» телефона, а в браузере звук синтезируется на месте.
 */
function emptyAlarmsHint() {
  const usesSystemClock = isNativePlatform() && getState().useSystemClock !== false;
  return usesSystemClock
    ? 'Добавьте первый — он передастся в системные «Часы» Android.'
    : 'Добавьте первый — звук синтезируется прямо в браузере.';
}

function render() {
  if (!root) return;

  syncAlarmsBadge();

  const { alarms } = getState();
  const enabledCount = alarms.filter((alarm) => alarm.enabled).length;
  const notification = getNotificationState();

  const listMarkup = alarms.length
    ? `<ul class="alarm-list">${alarms.map(renderAlarmItem).join('')}</ul>`
    : `
      <div class="empty-state">
        ${ICONS.bellLarge}
        <p>Будильников пока нет.<br>${emptyAlarmsHint()}</p>
      </div>`;

  const clockAvailable = isSystemAlarmSupported();

  root.innerHTML = `
    ${renderAlarmStatus()}
    <div class="alarm-toolbar">
      <div class="alarm-toolbar__meta">
        <span class="aero-badge aero-badge--soft">${alarms.length
          ? `${alarms.length} ${pluralize(alarms.length, ['будильник', 'будильника', 'будильников'])} · ${enabledCount} вкл.`
          : 'Будильников нет'}</span>
        <button type="button" class="aero-btn aero-btn--ghost alarm-notify${notification.granted ? ' is-granted' : ''}"
          data-action="notify" ${notification.disabled ? 'disabled' : ''}>
          ${ICONS.bell}${notification.label}
        </button>
      </div>
      <div class="alarm-toolbar__tools">
        <button type="button" class="aero-btn aero-btn--ghost alarm-tool" data-action="timer"
          title="Быстрый запуск таймера">
          ${ICONS.timer}<span>+ Таймер</span>
        </button>
        <button type="button" class="aero-btn aero-btn--ghost alarm-tool${clockAvailable ? ' is-native' : ''}"
          data-action="clock" title="${clockAvailable
            ? 'Открыть системные «Часы» телефона'
            : 'Системные «Часы» доступны в Android-приложении'}">
          ${ICONS.clock}<span>Часы телефона</span>
        </button>
        <button type="button" class="aero-btn aero-btn--accent" data-action="add">
          ${ICONS.plus}<span>Новый</span>
        </button>
      </div>
    </div>
    ${listMarkup}
    ${renderTimers()}
    <p class="panel-block__note">
      Напоминания из календаря с указанным временем срабатывают автоматически.
      ${isNativePlatform()
        ? 'На устройстве работают нативные уведомления и системные «Часы».'
        : 'Звук включается после первого касания страницы — так требует браузер.'}
      ${clockAvailable
        ? ' Будильники и таймеры уходят в системные «Часы» — это отключается в настройках.'
        : ' В Android-приложении будильники и таймеры дублируются в системные «Часы».'}
    </p>`;
}

function renderAlarmItem(alarm) {
  const schedule = describeAlarm(alarm);
  const melody = MELODY_TITLES[alarm.melody] ?? MELODY_TITLES.crystal;

  return `
    <li class="alarm-item${alarm.enabled ? '' : ' is-off'}" data-id="${escapeHtml(alarm.id)}">
      <button type="button" class="alarm-item__main" data-action="edit" data-id="${escapeHtml(alarm.id)}"
        aria-label="Изменить будильник ${escapeHtml(alarm.time)} — ${escapeHtml(alarm.label)}">
        <span class="alarm-item__time">${escapeHtml(alarm.time)}</span>
        <span class="alarm-item__info">
          <span class="alarm-item__label">${escapeHtml(alarm.label)}</span>
          <span class="alarm-item__meta">${escapeHtml(schedule)} · ${escapeHtml(melody)}</span>
        </span>
      </button>
      <button type="button" class="aero-switch" data-action="toggle" data-id="${escapeHtml(alarm.id)}"
        role="switch" aria-checked="${alarm.enabled}"
        aria-label="${alarm.enabled ? 'Выключить' : 'Включить'} будильник ${escapeHtml(alarm.time)}"></button>
      <button type="button" class="aero-btn aero-btn--ghost alarm-clock-btn" data-action="system" data-id="${escapeHtml(alarm.id)}"
        title="Отправить будильник в системные «Часы»" ${alarm.enabled ? '' : 'disabled'}>В Часы</button>
      <button type="button" class="aero-btn aero-btn--icon aero-btn--ghost" data-action="delete" data-id="${escapeHtml(alarm.id)}"
        aria-label="Удалить будильник ${escapeHtml(alarm.time)}" title="Удалить">${ICONS.trash}</button>
    </li>`;
}

function describeAlarm(alarm) {
  if (alarm.days.length === 7) return 'Каждый день';
  if (alarm.days.length) return alarm.days.map((day) => WEEKDAY_BY_NUM[day]?.short ?? '').join(', ');
  if (alarm.date) return `Один раз · ${formatHumanDate(alarm.date)}`;
  return 'Каждый день';
}

function formatHumanDate(iso) {
  const date = parseISODate(iso);
  return date.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' });
}

function toggleAlarm(id) {
  const alarm = getState().alarms.find((item) => item.id === id);
  if (!alarm) return;
  updateAlarm(id, { enabled: !alarm.enabled });
}

function deleteAlarm(id) {
  const alarm = getState().alarms.find((item) => item.id === id);
  if (!alarm) return;
  const confirmed = window.confirm(`Удалить будильник «${alarm.label}» на ${alarm.time}?`);
  if (!confirmed) return;
  removeAlarm(id);
}

/* ===== Таймеры: локальный отсчёт и системные «Часы» ===== */

/** 900 → «15 мин», 5400 → «1 ч 30 мин», 45 → «45 с». */
export function formatTimerDuration(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total % 60;

  const parts = [];
  if (hours) parts.push(`${hours} ч`);
  if (minutes) parts.push(`${minutes} мин`);
  if (rest) parts.push(`${rest} с`);
  return parts.length ? parts.join(' ') : '0 с';
}

function formatTimerRemaining(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;

  return hours > 0
    ? `${hours}:${pad(minutes)}:${pad(seconds)}`
    : `${pad(minutes)}:${pad(seconds)}`;
}

/** setTimeout с unref: в Node-тестах таймер не удерживает процесс. */
function armTimeout(callback, ms) {
  const id = window.setTimeout(callback, ms);
  if (id && typeof id.unref === 'function') id.unref();
  return id;
}

/**
 * Запускает таймер: на Android с включёнными системными «Часами» — через
 * AlarmClock API, иначе — встроенный обратный отсчёт с Aero-оверлеем.
 * @returns {Promise<{ ok: boolean, engine?: 'system'|'local', seconds?: number, label?: string, reason?: string }>}
 */
export async function startTimer({ seconds, label = 'Таймер', skipUi } = {}) {
  const total = Math.round(Number(seconds));
  if (!Number.isFinite(total) || total < 1 || total > MAX_TIMER_SECONDS) {
    return { ok: false, reason: 'Длительность таймера должна быть от 1 до 86400 секунд' };
  }

  const state = getState();
  const title = String(label ?? '').trim().slice(0, 80) || 'Таймер';
  const quiet = skipUi === undefined ? state.systemClockSkipUi === true : skipUi === true;

  // Не блокируем запуск синхронной проверкой платформы: setSystemTimer сам
  // дождётся @capacitor/core и вернёт точную причину, а при ошибке запустим
  // локальный отсчёт, чтобы таймер точно работал.
  if (state.useSystemClock !== false) {
    const result = await setSystemTimer({ seconds: total, label: title, skipUi: quiet });
    if (result.ok) {
      registerTimer({ seconds: total, label: title, engine: 'system' });
      return { ok: true, engine: 'system', seconds: total, label: title };
    }
    if (result.reason !== SYSTEM_ALARM_WEB_REASON) {
      console.warn('[alarms] Системный таймер недоступен, запускаю локальный:', result.reason);
    }
  }

  registerTimer({ seconds: total, label: title, engine: 'local' });
  return { ok: true, engine: 'local', seconds: total, label: title };
}

function registerTimer({ seconds, label, engine }) {
  timerSeq += 1;
  const id = `tmr_${Date.now().toString(36)}${timerSeq.toString(36)}`;
  const entry = {
    id,
    seconds,
    label,
    engine,
    dueAt: Date.now() + seconds * 1000,
    timeoutId: 0,
  };

  entry.timeoutId = armTimeout(() => finishTimer(id), seconds * 1000);
  timers.set(id, entry);
  render();
  syncTimerTicker();
  return entry;
}

function finishTimer(id) {
  const timer = timers.get(id);
  if (!timer) return;

  timers.delete(id);
  render();
  syncTimerTicker();

  // Системные «Часы» звонят сами — Aero-оверлей нужен только локальному отсчёту.
  if (timer.engine !== 'local') return;

  showAlarmOverlay({
    kind: 'timer',
    id: timer.id,
    title: timer.label,
    time: formatTimerDuration(timer.seconds),
    melody: 'chime',
  });
}

function cancelTimer(id) {
  const timer = timers.get(id);
  if (!timer) return;

  window.clearTimeout(timer.timeoutId);
  timers.delete(id);
  render();
  syncTimerTicker();
}

function syncTimerTicker() {
  const hasLocal = [...timers.values()].some((timer) => timer.engine === 'local');

  if (hasLocal && !timerTickerId) {
    timerTickerId = window.setInterval(updateTimerLabels, 1000);
    if (timerTickerId && typeof timerTickerId.unref === 'function') timerTickerId.unref();
  } else if (!hasLocal && timerTickerId) {
    window.clearInterval(timerTickerId);
    timerTickerId = 0;
  }
}

function updateTimerLabels() {
  if (!root) return;

  timers.forEach((timer) => {
    if (timer.engine !== 'local') return;
    const element = root.querySelector(`[data-timer-id="${timer.id}"] [data-role="timer-left"]`);
    if (element) element.textContent = formatTimerRemaining(timer.dueAt - Date.now());
  });
}

function renderTimers() {
  if (!timers.size) return '';

  const items = [...timers.values()].map((timer) => {
    const isSystem = timer.engine === 'system';
    const remaining = formatTimerRemaining(timer.dueAt - Date.now());

    return `
      <li class="timer-item" data-timer-id="${escapeHtml(timer.id)}">
        <span class="timer-item__left" data-role="timer-left">${escapeHtml(remaining)}</span>
        <span class="timer-item__info">
          <span class="timer-item__label">${escapeHtml(timer.label)}</span>
          <span class="timer-item__meta">${isSystem ? 'Системные «Часы»' : 'Обратный отсчёт Aero'} · ${escapeHtml(formatTimerDuration(timer.seconds))}</span>
        </span>
        ${isSystem
          ? '<button type="button" class="aero-btn aero-btn--ghost alarm-tool" data-action="timers">Открыть</button>'
          : `<button type="button" class="aero-btn aero-btn--icon aero-btn--ghost" data-action="timer-cancel" data-id="${escapeHtml(timer.id)}" aria-label="Отменить таймер ${escapeHtml(timer.label)}" title="Отменить">${ICONS.trash}</button>`}
      </li>`;
  }).join('');

  return `
    <div class="timer-block">
      <p class="timer-block__title">Активные таймеры</p>
      <ul class="timer-list">${items}</ul>
    </div>`;
}

/* ===== Системные «Часы» Android: будильники ===== */

/**
 * Будильник уходит в системные «Часы», если у него нет конкретной будущей
 * календарной даты: повторяющийся по дням недели или разовый на ближайшие 24 ч.
 * toleranceMs — допуск на «уже наступило» (нужен в тикере на момент звонка).
 */
export function usesSystemClockAlarm(alarm, now = new Date(), toleranceMs = 0) {
  if (!alarm || alarm.enabled === false || !alarm.time) return false;
  if (Array.isArray(alarm.days) && alarm.days.length) return true;
  if (!alarm.date) return true;

  const target = new Date(`${alarm.date}T${alarm.time}:00`);
  if (Number.isNaN(target.getTime())) return false;

  const diff = target.getTime() - now.getTime();
  return diff > -Math.abs(toleranceMs) && diff <= 24 * 60 * 60 * 1000;
}

async function pushAlarmToSystemClock(alarm, { skipUi } = {}) {
  const state = getState();
  const result = await setSystemAlarm({
    time: alarm.time,
    label: alarm.label,
    days: alarm.days,
    skipUi: skipUi === undefined ? state.systemClockSkipUi === true : skipUi === true,
  });

  if (result.ok) {
    systemAlarmIds.add(alarm.id);
  } else {
    console.warn('[alarms] Будильник не отправлен в системные «Часы»:', result.reason);
  }

  return result;
}

/** Отложенная отправка: быстрые правки одного будильника дают один интент. */
function scheduleSystemPush(alarm) {
  const pending = systemPushTimers.get(alarm.id);
  if (pending) window.clearTimeout(pending);

  const timerId = armTimeout(() => {
    systemPushTimers.delete(alarm.id);
    const fresh = getState().alarms.find((item) => item.id === alarm.id);
    if (!fresh || !fresh.enabled || !usesSystemClockAlarm(fresh)) return;
    void pushAlarmToSystemClock(fresh);
  }, 500);

  systemPushTimers.set(alarm.id, timerId);
}

/** Реакция на правки будильников: пушим в «Часы» и предупреждаем об удалении. */
function handleSystemClockChanges(state, meta = {}) {
  if (!isSystemAlarmSupported()) return;

  const type = meta.type;
  const id = meta.id;

  if (type === 'reset') {
    systemAlarmIds.clear();
    return;
  }

  if (type === 'alarm-remove') {
    if (systemAlarmIds.delete(id)) {
      showClockHint(
        'Будильник удалён только в Aero Calendar — в «Часах» телефона он остался. Удалите его там.',
        { hold: SYSTEM_ALARM_HINT_HOLD },
      );
    }
    return;
  }

  if (type === 'alarm-add' || type === 'alarm-toggle' || type === 'alarm-update') {
    const alarm = state.alarms.find((item) => item.id === id);

    if (alarm && alarm.enabled && state.useSystemClock !== false && usesSystemClockAlarm(alarm)) {
      scheduleSystemPush(alarm);
      return;
    }

    if (systemAlarmIds.delete(id)) {
      showClockHint(
        'Будильник выключен в Aero Calendar — в «Часах» телефона он остался. Отключите его там.',
        { hold: SYSTEM_ALARM_HINT_HOLD },
      );
    }
  }
}

async function handleAlarmToClock(id) {
  const alarm = getState().alarms.find((item) => item.id === id);
  if (!alarm) {
    showAlarmStatus('Будильник не найден — обновите список', { error: true });
    return;
  }

  // Кнопка обязана дать видимый отклик ещё до ответа нативного плагина
  showAlarmStatus('Открываю Часы телефона…');

  const result = await pushAlarmToSystemClock(alarm);
  if (result.ok) {
    showAlarmStatus(`Будильник ${alarm.time} отправлен в «Часы» телефона`);
    return;
  }

  showAlarmStatus(`Не удалось открыть «Часы»: ${result.reason}`, { error: true, hold: 9000 });
}

async function handleSystemAlarmsOpen() {
  showAlarmStatus('Открываю Часы телефона…');

  const result = await openSystemAlarms();
  if (result.ok) {
    showAlarmStatus('Системные «Часы» открыты', { hold: 3000 });
    return;
  }

  showAlarmStatus(`Не удалось открыть «Часы»: ${result.reason}`, { error: true, hold: 9000 });
}

async function handleSystemTimersOpen() {
  showAlarmStatus('Открываю таймеры в «Часах»…');

  const result = await openSystemTimers();
  if (result.ok) {
    showAlarmStatus('Таймеры «Часов» открыты', { hold: 3000 });
    return;
  }

  showAlarmStatus(`Не удалось открыть таймеры: ${result.reason}`, { error: true, hold: 9000 });
}

/* ===== Статус-баннер вверху вкладки «Будильники» ===== */

function renderAlarmStatus() {
  if (!alarmStatus) return '';

  return `
    <div class="alarm-status${alarmStatus.error ? ' is-error' : ''}" role="status" aria-live="polite">
      <span class="alarm-status__dot" aria-hidden="true"></span>
      <span class="alarm-status__text">${escapeHtml(alarmStatus.text)}</span>
    </div>`;
}

/**
 * Показывает статус операции на 5 секунд. Вызывается на каждое нажатие
 * «Часы телефона», «В Часы» и «+ Таймер», чтобы кнопка никогда не молчала.
 */
function showAlarmStatus(text, { error = false, hold = 5000 } = {}) {
  alarmStatus = { text: String(text ?? ''), error };
  window.clearTimeout(alarmStatusTimer);
  alarmStatusTimer = window.setTimeout(() => {
    alarmStatus = null;
    render();
  }, hold);

  if (root) render();
  else console.info('[alarms]', text);
}

/* ===== Подсказка с кнопкой «Открыть Часы» ===== */

function ensureClockHint() {
  if (clockHintEl) return clockHintEl;
  if (typeof document === 'undefined' || typeof document.createElement !== 'function' || !document.body) {
    return null;
  }

  clockHintEl = document.createElement('div');
  clockHintEl.className = 'alarm-hint aero-panel';
  clockHintEl.hidden = true;
  clockHintEl.setAttribute('role', 'status');
  clockHintEl.innerHTML = `
    <p class="alarm-hint__text" data-role="text"></p>
    <button type="button" class="aero-btn aero-btn--ghost alarm-hint__btn" data-role="clock">Открыть Часы</button>
    <button type="button" class="aero-btn aero-btn--icon aero-btn--ghost alarm-hint__close" data-role="close" aria-label="Скрыть подсказку">×</button>`;

  clockHintEl.addEventListener('click', (event) => {
    const role = event.target.closest('[data-role]')?.dataset.role;
    if (role === 'clock') void openSystemAlarms();
    if (role === 'close') hideClockHint();
  });

  document.body.append(clockHintEl);
  return clockHintEl;
}

function showClockHint(message, { hold = 6000 } = {}) {
  const element = ensureClockHint();
  if (!element) return;

  element.querySelector('[data-role="text"]').textContent = message;
  const clockButton = element.querySelector('[data-role="clock"]');
  if (clockButton) clockButton.hidden = !isSystemAlarmSupported();

  element.hidden = false;
  element.classList.add('is-visible');
  window.clearTimeout(clockHintTimer);
  clockHintTimer = window.setTimeout(hideClockHint, hold);
}

function hideClockHint() {
  if (!clockHintEl) return;
  clockHintEl.hidden = true;
  clockHintEl.classList.remove('is-visible');
}

function collectReminders() {
  return getState().events.filter((event) => event.type === 'reminder' && !event.completed && event.time);
}

function getNotificationState() {
  // На Android браузерные Notification API не работают — статус берём у Capacitor
  if (isNativePlatform()) {
    const state = nativeNotificationsCache;
    return {
      label: state.label,
      disabled: state.disabled,
      granted: state.granted,
      native: true,
    };
  }

  if (typeof window === 'undefined' || !('Notification' in window)) {
    return { label: 'Уведомления не поддерживаются', disabled: true, granted: false };
  }
  if (Notification.permission === 'granted') {
    return { label: 'Уведомления включены', disabled: true, granted: true };
  }
  if (Notification.permission === 'denied') {
    return { label: 'Уведомления заблокированы', disabled: true, granted: false };
  }
  return { label: 'Включить уведомления', disabled: false, granted: false };
}

/** Статус нативных уведомлений Capacitor (Android): checkPermissions/requestPermissions. */
async function refreshNativeNotificationState({ request = false } = {}) {
  if (!isNativePlatform()) return nativeNotificationsCache;

  const modules = await loadLocalNotifications();
  const LocalNotifications = modules?.LocalNotifications;

  if (!LocalNotifications) {
    nativeNotificationsCache = {
      label: 'Нативные уведомления недоступны',
      disabled: true,
      granted: false,
    };
    render();
    return nativeNotificationsCache;
  }

  try {
    let status = await LocalNotifications.checkPermissions();
    if (request && status?.display !== 'granted') {
      status = await LocalNotifications.requestPermissions();
    }

    const granted = status?.display === 'granted';
    nativeNotificationsCache = {
      label: granted ? 'Нативные уведомления активны' : 'Включить уведомления',
      disabled: granted,
      granted,
    };
  } catch (error) {
    console.warn('[alarms] Не удалось проверить нативные уведомления:', error);
    nativeNotificationsCache = {
      label: 'Включить уведомления',
      disabled: false,
      granted: false,
    };
  }

  render();
  return nativeNotificationsCache;
}

/** Правый бейдж шапки: «Часы Android» / «Нативные» вместо «Web Audio» на устройстве. */
function syncAlarmsBadge() {
  if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;

  const badge = document.getElementById(ALARMS_BADGE_ID);
  if (!badge) return;

  if (!isNativePlatform()) {
    badge.textContent = 'Web Audio';
    badge.title = 'Звук и сигналы синтезируются в браузере (Web Audio API)';
    return;
  }

  const useClock = getState().useSystemClock !== false;
  badge.textContent = useClock ? 'Часы Android' : 'Нативные';
  badge.title = useClock
    ? 'Будильники и таймеры уходят в системные «Часы» Android'
    : 'Нативные уведомления и сигналы Capacitor';
}

async function requestNotificationPermission() {
  if (isNativePlatform()) {
    await refreshNativeNotificationState({ request: true });
    return;
  }

  if (!('Notification' in window)) return;

  try {
    await Notification.requestPermission();
  } catch (error) {
    console.warn('[alarms] Не удалось запросить разрешение на уведомления:', error);
  }

  render();
}

function pluralize(count, forms) {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return forms[0];
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return forms[1];
  return forms[2];
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[character]));
}

/* ===== Модалка будильника ===== */

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function pad(value) {
  return String(value).padStart(2, '0');
}

function defaultAlarmDraft() {
  const date = new Date();
  date.setSeconds(0, 0);
  date.setMinutes(0);
  date.setHours(date.getHours() + 1);

  return {
    time: `${pad(date.getHours())}:${pad(date.getMinutes())}`,
    label: 'Будильник',
    days: [],
    date: formatISODate(date),
    melody: 'crystal',
    enabled: true,
  };
}

function openAlarmModal(alarmId = null) {
  const existing = alarmId ? getState().alarms.find((alarm) => alarm.id === alarmId) : null;
  const draft = existing ?? defaultAlarmDraft();

  const content = `
    <form class="aero-form" id="alarm-form" novalidate>
      <div class="alarm-form__row">
        <label class="field alarm-form__time">
          <span class="field__label">Время</span>
          <input class="aero-input alarm-time-input" name="time" type="time" required value="${escapeHtml(draft.time)}" data-autofocus />
        </label>
        <label class="field field--grow">
          <span class="field__label">Подпись</span>
          <input class="aero-input" name="label" type="text" maxlength="60" placeholder="Например, Подъём" value="${escapeHtml(draft.label)}" />
        </label>
      </div>
      <div class="field">
        <span class="field__label">Дни повторения</span>
        <div class="day-chips" data-role="days" role="group" aria-label="Дни недели">
          ${WEEKDAYS.map((day) => `
            <button type="button" class="chip-btn" data-day="${day.num}" aria-pressed="${draft.days.includes(day.num)}" aria-label="${day.full}">
              ${day.short}
            </button>`).join('')}
        </div>
        <p class="form-hint" data-role="days-hint"></p>
      </div>
      <label class="field" data-role="date-field">
        <span class="field__label">Дата разового сигнала</span>
        <input class="aero-input" type="date" name="date" value="${escapeHtml(draft.date || todayISO())}" />
      </label>
      <div class="form-grid">
        <label class="field">
          <span class="field__label">Мелодия</span>
          <select class="aero-input" name="melody">
            ${ALARM_MELODIES.map((melody) => `
              <option value="${melody.id}" ${melody.id === draft.melody ? 'selected' : ''}>${escapeHtml(melody.title)}</option>`).join('')}
          </select>
        </label>
        <div class="field">
          <span class="field__label">Проверка звука</span>
          <button type="button" class="aero-btn aero-btn--ghost alarm-test" data-role="test">
            ${ICONS.play}<span>Тест звука</span>
          </button>
        </div>
      </div>
      <p class="form-error" data-role="error" role="alert"></p>
      <p class="form-hint">Если дни не выбраны — сигнал сработает один раз в указанную дату.</p>
    </form>`;

  const footer = `
    ${existing ? '<button type="button" class="aero-btn aero-btn--danger" data-role="delete">Удалить</button><span class="modal-footer-spacer"></span>' : ''}
    <button type="button" class="aero-btn aero-btn--ghost" data-role="cancel">Отмена</button>
    <button type="button" class="aero-btn aero-btn--accent" data-role="save">${existing ? 'Сохранить' : 'Добавить'}</button>`;

  openModal({
    kicker: 'Будильники · Web Audio',
    title: existing ? 'Редактирование будильника' : 'Новый будильник',
    content,
    footer,
    onMount(body, close) {
      const modalWindow = body.closest('.aero-modal__window');
      const form = body.querySelector('#alarm-form');
      const timeInput = form.querySelector('[name="time"]');
      const labelInput = form.querySelector('[name="label"]');
      const dateInput = form.querySelector('[name="date"]');
      const melodySelect = form.querySelector('[name="melody"]');
      const dateField = form.querySelector('[data-role="date-field"]');
      const daysHint = form.querySelector('[data-role="days-hint"]');
      const errorEl = form.querySelector('[data-role="error"]');
      const dayButtons = Array.from(form.querySelectorAll('[data-day]'));
      const selectedDays = new Set(draft.days);

      const showError = (message) => {
        errorEl.textContent = message;
      };

      const updateDays = () => {
        const hasDays = selectedDays.size > 0;
        dayButtons.forEach((button) => {
          const active = selectedDays.has(Number(button.dataset.day));
          button.classList.toggle('is-active', active);
          button.setAttribute('aria-pressed', String(active));
        });
        dateField.classList.toggle('is-hidden', hasDays);
        dateInput.disabled = hasDays;
        daysHint.textContent = hasDays
          ? 'Сигнал повторяется в выбранные дни недели.'
          : 'Дни не выбраны — разовый сигнал на дату ниже.';
      };

      const submit = () => {
        showError('');
        const time = timeInput.value;
        if (!TIME_RE.test(time)) {
          showError('Укажите время в формате ЧЧ:ММ.');
          timeInput.focus();
          return;
        }

        const days = [...selectedDays].sort((a, b) => a - b);
        let date = null;

        if (!days.length) {
          date = dateInput.value || todayISO();
          const dateTime = new Date(`${date}T${time}:00`);
          if (Number.isNaN(dateTime.getTime())) {
            showError('Выберите корректную дату.');
            return;
          }
          if (dateTime.getTime() < Date.now() - 59000) {
            showError('Это время уже прошло — выберите будущую дату.');
            return;
          }
        }

        const payload = {
          time,
          label: labelInput.value.trim() || 'Будильник',
          days,
          date,
          melody: melodySelect.value,
          enabled: existing ? existing.enabled : true,
        };

        if (existing) updateAlarm(existing.id, payload);
        else addAlarm(payload);

        stopAlarmSound();
        close();
      };

      dayButtons.forEach((button) => {
        button.addEventListener('click', () => {
          const day = Number(button.dataset.day);
          if (selectedDays.has(day)) selectedDays.delete(day);
          else selectedDays.add(day);
          updateDays();
        });
      });

      form.querySelector('[data-role="test"]')?.addEventListener('click', () => {
        const started = playMelody(melodySelect.value, {
          duration: 4,
          fadeIn: 0.4,
          volume: 0.5,
          loop: false,
        });
        if (!started) showError('Браузер не разрешил звук — нажмите ещё раз.');
      });

      form.addEventListener('submit', (event) => {
        event.preventDefault();
        submit();
      });

      modalWindow.querySelector('[data-role="save"]')?.addEventListener('click', submit);
      modalWindow.querySelector('[data-role="cancel"]')?.addEventListener('click', close);
      modalWindow.querySelector('[data-role="delete"]')?.addEventListener('click', () => {
        const confirmed = window.confirm(`Удалить будильник «${existing.label}» на ${existing.time}?`);
        if (!confirmed) return;
        removeAlarm(existing.id);
        stopAlarmSound();
        close();
      });

      updateDays();
    },
    onClose() {
      stopAlarmSound();
    },
  });
}

/* ===== Модалка быстрого таймера ===== */

function openTimerModal() {
  const content = `
    <form class="aero-form" id="timer-form" novalidate>
      <div class="field">
        <span class="field__label">Быстрый выбор</span>
        <div class="timer-chips" role="group" aria-label="Быстрый выбор длительности">
          ${TIMER_PRESETS.map((preset) => `
            <button type="button" class="timer-chip" data-minutes="${preset.minutes}" aria-pressed="false">${escapeHtml(preset.title)}</button>`).join('')}
        </div>
      </div>
      <div class="form-grid">
        <label class="field">
          <span class="field__label">Минуты</span>
          <input class="aero-input" type="number" name="minutes" min="0" max="1440" step="1" inputmode="numeric" value="15" data-autofocus />
        </label>
        <label class="field">
          <span class="field__label">Секунды</span>
          <input class="aero-input" type="number" name="seconds" min="0" max="59" step="1" inputmode="numeric" value="0" />
        </label>
      </div>
      <label class="field">
        <span class="field__label">Описание таймера</span>
        <input class="aero-input" type="text" name="label" maxlength="60" placeholder="Например, Проверить духовку" />
      </label>
      <p class="form-error" data-role="error" role="alert"></p>
      <p class="form-hint">${isSystemAlarmSupported()
        ? 'На Android таймер сразу уходит в системные «Часы», если это включено в настройках.'
        : 'В браузере работает встроенный обратный отсчёт Aero Calendar.'}</p>
    </form>`;

  const footer = `
    <button type="button" class="aero-btn aero-btn--ghost" data-role="cancel">Отмена</button>
    <button type="button" class="aero-btn aero-btn--accent" data-role="start">Запустить</button>`;

  openModal({
    kicker: 'Таймеры · обратный отсчёт',
    title: 'Новый таймер',
    content,
    footer,
    onMount(body, close) {
      const modalWindow = body.closest('.aero-modal__window');
      const form = body.querySelector('#timer-form');
      const minutesInput = form.querySelector('[name="minutes"]');
      const secondsInput = form.querySelector('[name="seconds"]');
      const labelInput = form.querySelector('[name="label"]');
      const errorEl = form.querySelector('[data-role="error"]');
      const chips = Array.from(form.querySelectorAll('[data-minutes]'));
      let busy = false;

      const totalSeconds = () => (
        Math.max(0, Math.floor(Number(minutesInput.value) || 0)) * 60
        + Math.max(0, Math.floor(Number(secondsInput.value) || 0))
      );

      const syncChips = () => {
        const total = totalSeconds();
        chips.forEach((chip) => {
          chip.setAttribute('aria-pressed', String(Number(chip.dataset.minutes) * 60 === total));
        });
      };

      chips.forEach((chip) => {
        chip.addEventListener('click', () => {
          minutesInput.value = chip.dataset.minutes;
          secondsInput.value = '0';
          syncChips();
          labelInput.focus({ preventScroll: true });
        });
      });

      minutesInput.addEventListener('input', syncChips);
      secondsInput.addEventListener('input', syncChips);

      const submit = async () => {
        if (busy) return;
        errorEl.textContent = '';

        const total = totalSeconds();
        if (total < 1) {
          errorEl.textContent = 'Укажите длительность больше нуля.';
          minutesInput.focus();
          return;
        }
        if (total > MAX_TIMER_SECONDS) {
          errorEl.textContent = 'Максимальная длительность таймера — 24 часа.';
          return;
        }

        busy = true;
        showAlarmStatus('Открываю таймер…');

        const result = await startTimer({
          seconds: total,
          label: labelInput.value.trim() || 'Таймер',
        });
        busy = false;

        if (!result.ok) {
          const reason = result.reason || 'неизвестная ошибка';
          errorEl.textContent = `Не удалось запустить таймер: ${reason}`;
          showAlarmStatus(`Не удалось запустить таймер: ${reason}`, { error: true, hold: 9000 });
          return;
        }

        close();
        showAlarmStatus(result.engine === 'system'
          ? `Таймер на ${formatTimerDuration(total)} отправлен в «Часы»`
          : `Таймер на ${formatTimerDuration(total)} запущен в Aero Calendar`, { hold: 5000 });
      };

      form.addEventListener('submit', (event) => {
        event.preventDefault();
        void submit();
      });

      modalWindow.querySelector('[data-role="start"]')?.addEventListener('click', () => void submit());
      modalWindow.querySelector('[data-role="cancel"]')?.addEventListener('click', close);
      syncChips();
    },
  });
}

/* ===== Синтезатор сигналов (Web Audio) ===== */

function ensureAudioContext() {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;

  try {
    if (!audioContext) audioContext = new Ctx();
    if (audioContext.state === 'suspended') audioContext.resume().catch(() => {});
    return audioContext;
  } catch (error) {
    console.warn('[alarms] AudioContext недоступен:', error);
    return null;
  }
}

function bindAudioUnlock() {
  if (audioUnlockBound) return;
  audioUnlockBound = true;

  const unlock = () => {
    ensureAudioContext();
  };

  document.addEventListener('pointerdown', unlock, { passive: true });
  document.addEventListener('keydown', unlock);
}

function scheduleNote(ctx, master, note, startAt) {
  const oscillator = ctx.createOscillator();
  const gain = ctx.createGain();
  const endAt = startAt + Math.max(0.08, note.d);
  const attack = Math.min(0.03, note.d * 0.25);

  oscillator.type = note.w || 'sine';
  oscillator.frequency.setValueAtTime(note.f, startAt);

  gain.gain.setValueAtTime(0.0001, startAt);
  gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, note.g), startAt + attack);
  gain.gain.exponentialRampToValueAtTime(0.0001, endAt);

  oscillator.connect(gain);
  gain.connect(master);
  oscillator.start(startAt);
  oscillator.stop(endAt + 0.08);

  oscillator.onended = () => {
    try {
      oscillator.disconnect();
      gain.disconnect();
    } catch (error) {
      // Узлы уже отключены.
    }
  };
}

/**
 * Проигрывает мелодию. Возвращает true, если звук запущен.
 * fadeIn — плавное нарастание громкости, как требует будильник.
 */
function playMelody(melodyId, { duration = 0, fadeIn = 8, volume = 0.6, loop = true } = {}) {
  stopAlarmSound();

  const ctx = ensureAudioContext();
  if (!ctx) return false;

  const definition = MELODY_NOTES[melodyId] ?? MELODY_NOTES.crystal;
  const master = ctx.createGain();
  const now = ctx.currentTime;

  master.gain.setValueAtTime(0.0001, now);
  master.gain.linearRampToValueAtTime(Math.max(0.0002, volume), now + Math.max(0.15, fadeIn));
  master.connect(ctx.destination);

  const scheduleLoop = () => {
    if (audioContext !== ctx) return;
    const startAt = ctx.currentTime + 0.06;
    definition.notes.forEach((note) => scheduleNote(ctx, master, note, startAt + note.t));
  };

  scheduleLoop();

  let loopTimer = 0;
  if (loop) loopTimer = window.setInterval(scheduleLoop, definition.loop * 1000);

  let finished = false;
  let durationTimer = 0;

  const stop = () => {
    if (finished) return;
    finished = true;

    window.clearInterval(loopTimer);
    window.clearTimeout(durationTimer);

    try {
      master.gain.cancelScheduledValues(ctx.currentTime);
      master.gain.setTargetAtTime(0.0001, ctx.currentTime, 0.08);
    } catch (error) {
      // Контекст мог быть уже закрыт — это нормально.
    }

    window.setTimeout(() => {
      try {
        master.disconnect();
      } catch (error) {
        // Узел уже отключён.
      }
    }, 350);

    if (currentSound?.stop === stop) currentSound = null;
  };

  if (duration > 0) {
    durationTimer = window.setTimeout(stop, duration * 1000);
  }

  currentSound = { stop };
  return true;
}

function stopAlarmSound() {
  if (!currentSound) return;
  const sound = currentSound;
  currentSound = null;
  try {
    sound.stop();
  } catch (error) {
    console.warn('[alarms] Не удалось остановить звук:', error);
  }
}

/* ===== Движок: тикер и срабатывания ===== */

export function startAlarmEngine() {
  if (!tickerId) {
    tickerId = window.setInterval(tick, 1000);
    tick();
    document.addEventListener('visibilitychange', handleVisibility);
  }
  return engineApi;
}

const engineApi = {
  get running() {
    return Boolean(tickerId);
  },
  stop() {
    window.clearInterval(tickerId);
    tickerId = 0;
    document.removeEventListener('visibilitychange', handleVisibility);
    hideAlarmOverlay();
  },
};

function handleVisibility() {
  if (!document.hidden && tickerId) tick();
}

function timeHM(date) {
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function matchesDay(alarm, now) {
  if (alarm.days.length) {
    const weekday = ((now.getDay() + 6) % 7) + 1;
    return alarm.days.includes(weekday);
  }
  if (alarm.date) return alarm.date === formatISODate(now);
  return true;
}

function pruneFired() {
  const now = Date.now();
  for (const [key, timestamp] of fired) {
    if (now - timestamp > 5 * 60 * 1000) fired.delete(key);
  }
}

function tick() {
  const now = new Date();
  const dateISO = formatISODate(now);
  const time = timeHM(now);
  const minuteKey = `${dateISO}T${time}`;

  if (minuteKey !== lastDateKey) {
    lastDateKey = minuteKey;
    pruneFired();
  }

  if (overlay && !overlay.hidden) return;

  for (const [key, snooze] of snoozes) {
    if (snooze.due <= now.getTime()) {
      snoozes.delete(key);
      triggerAlarm(snooze.payload);
      return;
    }
  }

  const state = getState();
  // На Android с включёнными системными «Часами» подходящие будильники звонят
  // через AlarmClock — собственный оверлей Aero для них не дублируем.
  const systemOwnsAlarms = isSystemAlarmSupported() && state.useSystemClock !== false;

  for (const alarm of state.alarms) {
    if (!alarm.enabled || alarm.time !== time || !matchesDay(alarm, now)) continue;
    if (systemOwnsAlarms && usesSystemClockAlarm(alarm, now, 120000)) continue;

    triggerAlarm({
      kind: 'alarm',
      id: alarm.id,
      title: alarm.label,
      time: alarm.time,
      melody: alarm.melody,
      oneTime: !alarm.days.length && Boolean(alarm.date),
    });
    return;
  }

  for (const event of state.events) {
    if (event.type !== 'reminder' || event.completed || !event.time) continue;
    if (event.date !== dateISO || event.time !== time) continue;

    triggerAlarm({
      kind: 'reminder',
      id: event.id,
      title: event.title,
      time: event.time,
      melody: REMINDER_MELODY,
      notes: event.notes,
    });
    return;
  }
}

function triggerAlarm(payload) {
  const key = `${lastDateKey}:${payload.kind}:${payload.id}`;
  if (fired.has(key)) return;

  fired.set(key, Date.now());
  showAlarmOverlay(payload);
}

/* ===== Полноэкранный Aero-оверлей ===== */

function ensureOverlay() {
  if (overlay) return overlay;

  overlay = document.createElement('div');
  overlay.className = 'alarm-overlay';
  overlay.hidden = true;
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.innerHTML = `
    <div class="alarm-overlay__backdrop" aria-hidden="true"></div>
    <div class="alarm-overlay__card aero-panel">
      <p class="alarm-overlay__kicker" data-role="kicker">Будильник</p>
      <time class="alarm-overlay__time" data-role="time" datetime="00:00">00:00</time>
      <h2 class="alarm-overlay__title" data-role="title">Будильник</h2>
      <p class="alarm-overlay__hint" data-role="hint"></p>
      <div class="alarm-overlay__actions">
        <button type="button" class="aero-btn aero-btn--ghost" data-action="snooze">Отложить на 5 мин</button>
        <button type="button" class="aero-btn aero-btn--accent" data-action="dismiss">Выключить</button>
      </div>
    </div>`;

  document.body.append(overlay);

  overlay.addEventListener('click', (event) => {
    const action = event.target.closest('[data-action]');
    if (!action) return;
    if (action.dataset.action === 'snooze') snoozeActiveAlarm();
    if (action.dataset.action === 'dismiss') dismissActiveAlarm();
  });

  overlay.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      dismissActiveAlarm();
      return;
    }
    if (event.key !== 'Tab') return;

    const items = Array.from(overlay.querySelectorAll('button'));
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];

    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });

  return overlay;
}

function showAlarmOverlay(payload) {
  activeTrigger = payload;
  closeModal();

  const element = ensureOverlay();
  const isAlarm = payload.kind === 'alarm';
  const isTimer = payload.kind === 'timer';

  const kicker = isAlarm ? 'Будильник' : isTimer ? 'Таймер' : 'Напоминание';
  const hint = isAlarm
    ? (MELODY_TITLES[payload.melody] ?? MELODY_TITLES.crystal)
    : isTimer
      ? 'Время вышло'
      : (payload.notes || 'Напоминание из календаря');

  const timeEl = element.querySelector('[data-role="time"]');
  element.querySelector('[data-role="kicker"]').textContent = kicker;
  timeEl.textContent = payload.time;
  if (isTimer) timeEl.removeAttribute('datetime');
  else timeEl.setAttribute('datetime', payload.time);
  element.querySelector('[data-role="title"]').textContent = payload.title;
  element.querySelector('[data-role="hint"]').textContent = hint;

  element.hidden = false;
  element.classList.add('is-active');
  document.body.classList.add('has-alarm');

  playMelody(payload.melody ?? 'crystal', {
    duration: 600,
    fadeIn: 10,
    volume: 0.65,
    loop: true,
  });
  sendNotification(payload);

  window.requestAnimationFrame(() => {
    element.querySelector('[data-action="snooze"]')?.focus({ preventScroll: true });
  });
}

function hideAlarmOverlay() {
  stopAlarmSound();
  if (!overlay) return;

  overlay.hidden = true;
  overlay.classList.remove('is-active');
  document.body.classList.remove('has-alarm');
  activeTrigger = null;
}

function snoozeActiveAlarm() {
  const payload = activeTrigger;
  if (!payload) return;

  snoozes.set(`${payload.kind}:${payload.id}`, {
    due: Date.now() + 5 * 60 * 1000,
    payload,
  });
  hideAlarmOverlay();
}

function dismissActiveAlarm() {
  const payload = activeTrigger;
  hideAlarmOverlay();
  if (!payload) return;

  if (payload.kind === 'alarm' && payload.oneTime) {
    updateAlarm(payload.id, { enabled: false });
  }
  if (payload.kind === 'reminder') {
    updateEvent(payload.id, { completed: true });
  }
}

function sendNotification(payload) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;

  try {
    const title = payload.kind === 'alarm'
      ? `Будильник · ${payload.time}`
      : payload.kind === 'timer'
        ? 'Таймер Aero Calendar'
        : `Напоминание · ${payload.time}`;

    const notification = new Notification(title, {
      body: payload.title,
      tag: `aero-${payload.kind}-${payload.id}`,
    });
    notification.onclick = () => {
      window.focus();
      notification.close();
    };
  } catch (error) {
    console.warn('[alarms] Не удалось показать уведомление:', error);
  }
}

/* ===== Адаптер Capacitor: нативные будильники и напоминания (этап 5) ===== */

function isNativePlatform() {
  if (typeof window === 'undefined') return false;
  const capacitor = window.Capacitor;
  if (!capacitor || typeof capacitor.isNativePlatform !== 'function') return false;
  try {
    return Boolean(capacitor.isNativePlatform());
  } catch (error) {
    return false;
  }
}

/** Ленивая загрузка плагинов: в браузере и в Node-тестах модуль не тянет натив. */
async function loadLocalNotifications() {
  if (!isNativePlatform()) return null;

  if (!localNotificationsPromise) {
    localNotificationsPromise = Promise.all([
      import('@capacitor/core'),
      import('@capacitor/local-notifications'),
    ])
      .then(([core, notifications]) => ({
        Capacitor: core.Capacitor,
        LocalNotifications: notifications.LocalNotifications,
      }))
      .catch((error) => {
        console.warn('[alarms] Не удалось загрузить @capacitor/local-notifications:', error);
        return null;
      });
  }

  return localNotificationsPromise;
}

/**
 * Стабильный положительный 32-битный id (FNV-1a) — Android требует Int32,
 * а одинаковые будильники должны получать одинаковые id после перезапуска.
 */
function stableNotificationId(key) {
  const text = String(key ?? '');
  let hash = 2166136261;

  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }

  const value = (hash >>> 0) % MAX_NOTIFICATION_ID;
  return value === 0 ? 1 : value;
}

/**
 * В state.js 1 = Пн … 7 = Вс, а в @capacitor/local-notifications
 * 1 = Вс, 2 = Пн … 7 = Сб.
 */
function capacitorWeekday(day) {
  const number = Number(day);
  return number === 7 ? 1 : number + 1;
}

function parseAlarmTime(value) {
  const [hour, minute] = String(value ?? '').split(':').map(Number);
  if (!Number.isInteger(hour) || !Number.isInteger(minute)) return null;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return { hour, minute };
}

function alarmDate(alarm) {
  if (alarm.date) {
    const parsed = new Date(`${alarm.date}T00:00:00`);
    if (!Number.isNaN(parsed.getTime())) return alarm.date;
  }
  return null;
}

function reminderTarget(event, now) {
  const time = parseAlarmTime(event.time);
  if (!time || !event.date) return null;

  const target = new Date(`${event.date}T${pad(time.hour)}:${pad(time.minute)}:00`);
  if (Number.isNaN(target.getTime()) || target.getTime() <= now.getTime()) return null;
  return target;
}

/** Полное расписание для нативного планировщика (Date-объекты — как ждёт плагин). */
function buildNativeNotifications(alarms = [], reminders = [], now = new Date()) {
  const notifications = [];
  // На Android с включёнными системными «Часами» такие будильники звонят через
  // AlarmClock — локальные уведомления для них не планируем, иначе будет двойной звонок.
  const skipSystemAlarms = isSystemAlarmSupported() && getState().useSystemClock !== false;

  alarms
    .filter((alarm) => alarm?.enabled)
    .filter((alarm) => !(skipSystemAlarms && usesSystemClockAlarm(alarm, now)))
    .forEach((alarm) => {
      const time = parseAlarmTime(alarm.time);
      if (!time) return;

      const days = Array.isArray(alarm.days) ? alarm.days : [];
      const title = `Будильник · ${alarm.time}`;
      const body = alarm.label || 'Будильник';
      const extra = { kind: 'alarm', sourceId: alarm.id };

      // Повторяемые сигналы: отдельное уведомление на каждый день недели
      if (days.length) {
        days.forEach((day) => {
          notifications.push({
            id: stableNotificationId(`alarm:${alarm.id}:${day}`),
            title,
            body,
            channelId: NATIVE_CHANNEL_ID,
            schedule: {
              on: { weekday: capacitorWeekday(day), hour: time.hour, minute: time.minute },
              repeats: true,
              allowWhileIdle: true,
            },
            extra,
          });
        });
        return;
      }

      // Разовый сигнал: дата из state.js или ближайшее будущее время в пределах 24 часов
      const dateISO = alarmDate(alarm);
      let target = null;

      if (dateISO) {
        const candidate = new Date(`${dateISO}T${pad(time.hour)}:${pad(time.minute)}:00`);
        if (!Number.isNaN(candidate.getTime()) && candidate.getTime() > now.getTime()) target = candidate;
      } else {
        target = new Date(now);
        target.setHours(time.hour, time.minute, 0, 0);
        if (target.getTime() <= now.getTime()) target.setDate(target.getDate() + 1);
      }

      if (!target) return;

      notifications.push({
        id: stableNotificationId(`alarm:${alarm.id}`),
        title,
        body,
        channelId: NATIVE_CHANNEL_ID,
        schedule: { at: target, allowWhileIdle: true },
        extra,
      });
    });

  // Напоминания из календаря — только невыполненные и в будущем
  reminders.forEach((event) => {
    const target = reminderTarget(event, now);
    if (!target) return;

    notifications.push({
      id: stableNotificationId(`reminder:${event.id}`),
      title: `Напоминание · ${event.time}`,
      body: event.notes ? `${event.title} · ${event.notes}` : event.title,
      channelId: NATIVE_CHANNEL_ID,
      schedule: { at: target, allowWhileIdle: true },
      extra: { kind: 'reminder', sourceId: event.id },
    });
  });

  return notifications;
}

/**
 * Синхронизация с нативным планировщиком.
 * В браузере сразу выходит — там продолжает работать Web Audio тикер.
 */
export function syncNativeAlarms(alarms = [], reminders = []) {
  const payload = buildNativeNotifications(alarms, reminders);

  if (!isNativePlatform()) {
    return { platform: 'web', scheduled: 0, payload };
  }

  void applyNativeSchedule(payload);
  return { platform: 'capacitor', scheduled: payload.length, payload };
}

/* ===== Планирование в Android ===== */

async function applyNativeSchedule(payload) {
  const modules = await loadLocalNotifications();
  const LocalNotifications = modules?.LocalNotifications;
  if (!LocalNotifications) return;

  try {
    const nativeNow = modules.Capacitor?.isNativePlatform?.() ?? true;
    if (!nativeNow) return;

    await ensureNativeChannel(LocalNotifications);

    const granted = await ensureNativePermissions(LocalNotifications);
    if (!granted) {
      console.warn('[alarms] Уведомления не разрешены — нативное расписание пропущено');
      return;
    }

    await cancelPendingNotifications(LocalNotifications);

    if (payload.length) {
      await LocalNotifications.schedule({ notifications: payload });
    }

    bindNativeActionListener(LocalNotifications);
  } catch (error) {
    console.warn('[alarms] Не удалось запланировать нативные уведомления:', error);
  }
}

/** Android-канал создаётся один раз за запуск приложения. */
async function ensureNativeChannel(LocalNotifications) {
  if (nativeChannelReady) return;

  try {
    await LocalNotifications.createChannel({
      id: NATIVE_CHANNEL_ID,
      name: 'Будильники Aero',
      description: 'Будильники и напоминания Aero Calendar',
      importance: 5,
      visibility: 1,
      vibration: true,
      lights: true,
    });
    nativeChannelReady = true;
  } catch (error) {
    console.warn('[alarms] Не удалось создать канал aero_alarms:', error);
  }
}

async function ensureNativePermissions(LocalNotifications) {
  try {
    const current = await LocalNotifications.checkPermissions();
    if (current?.display === 'granted') return true;

    const requested = await LocalNotifications.requestPermissions();
    return requested?.display === 'granted';
  } catch (error) {
    console.warn('[alarms] Не удалось проверить разрешения на уведомления:', error);
    return false;
  }
}

/** Снимаем всё ранее запланированное, чтобы правки не плодили дубли. */
async function cancelPendingNotifications(LocalNotifications) {
  try {
    const pending = await LocalNotifications.getPending();
    const notifications = Array.isArray(pending?.notifications) ? pending.notifications : [];
    if (!notifications.length) return;

    await LocalNotifications.cancel({
      notifications: notifications.map((item) => ({ id: item.id })),
    });
  } catch (error) {
    console.warn('[alarms] Не удалось очистить старые уведомления:', error);
  }
}

/** Тап по уведомлению открывает нужную вкладку приложения. */
function bindNativeActionListener(LocalNotifications) {
  if (nativeActionBound) return;
  nativeActionBound = true;

  try {
    LocalNotifications.addListener('localNotificationActionPerformed', (action) => {
      const extra = action?.notification?.extra ?? {};
      const target = extra.kind === 'alarm' ? '#alarms' : '#calendar';

      try {
        window.location.hash = target;
      } catch (error) {
        console.warn('[alarms] Не удалось переключить вкладку:', error);
      }
    });
  } catch (error) {
    console.warn('[alarms] Не удалось подписаться на действия уведомлений:', error);
  }
}



