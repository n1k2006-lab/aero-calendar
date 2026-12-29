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

/* ===== Инициализация и список ===== */

export function initAlarms() {
  root = document.querySelector('#alarms-content');
  if (!root) return;

  bindAudioUnlock();
  bindRootEvents();

  subscribe(() => {
    render();
    scheduleNativeSync();
  });

  render();
  startAlarmEngine();
  syncNativeAlarms(getState().alarms, collectReminders());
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

    const { id } = action.dataset;
    if (action.dataset.action === 'add') {
      openAlarmModal();
      return;
    }
    if (action.dataset.action === 'notify') {
      requestNotificationPermission();
      return;
    }
    if (!id) return;

    if (action.dataset.action === 'edit') openAlarmModal(id);
    if (action.dataset.action === 'toggle') toggleAlarm(id);
    if (action.dataset.action === 'delete') deleteAlarm(id);
  });
}

function render() {
  if (!root) return;

  const { alarms } = getState();
  const enabledCount = alarms.filter((alarm) => alarm.enabled).length;
  const notification = getNotificationState();

  const listMarkup = alarms.length
    ? `<ul class="alarm-list">${alarms.map(renderAlarmItem).join('')}</ul>`
    : `
      <div class="empty-state">
        ${ICONS.bellLarge}
        <p>Будильников пока нет.<br>Добавьте первый — звук синтезируется прямо в браузере.</p>
      </div>`;

  root.innerHTML = `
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
      <button type="button" class="aero-btn aero-btn--accent" data-action="add">
        ${ICONS.plus}<span>Новый</span>
      </button>
    </div>
    ${listMarkup}
    <p class="panel-block__note">
      Напоминания из календаря с указанным временем срабатывают автоматически.
      Звук включается после первого касания страницы — так требует браузер.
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

function collectReminders() {
  return getState().events.filter((event) => event.type === 'reminder' && !event.completed && event.time);
}

function getNotificationState() {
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

async function requestNotificationPermission() {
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

  for (const alarm of state.alarms) {
    if (!alarm.enabled || alarm.time !== time || !matchesDay(alarm, now)) continue;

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
  const hint = isAlarm
    ? (MELODY_TITLES[payload.melody] ?? MELODY_TITLES.crystal)
    : (payload.notes || 'Напоминание из календаря');

  element.querySelector('[data-role="kicker"]').textContent = isAlarm ? 'Будильник' : 'Напоминание';
  element.querySelector('[data-role="time"]').textContent = payload.time;
  element.querySelector('[data-role="time"]').setAttribute('datetime', payload.time);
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

  alarms
    .filter((alarm) => alarm?.enabled)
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



