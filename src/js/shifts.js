/**
 * shifts.js — сменный рабочий график на экране календаря.
 *
 * Модуль отвечает только за UI разметки: режим «График» над сеткой месяца,
 * стеклянную панель-кисть (Р / Д / Н / В / Ластик), автозаполнение по циклу и
 * «Очистить месяц». Сами данные живут в state.js (словарь shifts), поэтому
 * любая отметка сразу сохраняется в localStorage и уезжает в Android-виджет
 * через подписку widget-bridge.js.
 *
 * Режим и активная кисть — состояние сессии: при перезагрузке страницы
 * календарь снова открывается в обычном режиме выбора дня.
 */

import {
  DEFAULT_SHIFT_CYCLE_DAYS,
  SHIFT_IDS,
  SHIFT_TYPES,
  applyShiftCycle,
  clearMonthShifts,
  getState,
  parseISODate,
  setShift,
  todayISO,
} from './state.js';
import { triggerHaptic } from './haptics.js';

/** Кисти панели: четыре смены и «Ластик» (снимает отметку). */
export const SHIFT_TOOLS = [...SHIFT_IDS, 'eraser'];

/**
 * Пресеты циклов для подменной смены:
 *  - day-night — сутки через трое: Д-Н-В-В;
 *  - two-two   — 2/2: Р-Р-В-В;
 *  - five-two  — пятидневка: 5 рабочих и 2 выходных.
 */
export const SHIFT_CYCLE_PRESETS = [
  { id: 'day-night', label: 'Д-Н-В-В', pattern: ['day', 'night', 'off', 'off'] },
  { id: 'two-two', label: '2/2 (Р-Р-В-В)', pattern: ['work', 'work', 'off', 'off'] },
  { id: 'five-two', label: '5/2', pattern: ['work', 'work', 'work', 'work', 'work', 'off', 'off'] },
];

/** Подписи кистей для строки-подсказки. */
const TOOL_LABELS = {
  work: 'Рабочий · Р',
  day: 'День · Д',
  night: 'Ночь · Н',
  off: 'Выходной · В',
  eraser: 'Ластик',
};

let refs = null;
let mode = false;
let tool = 'work';
let cyclePresetId = SHIFT_CYCLE_PRESETS[0].id;
let overwrite = true;
let getVisibleMonth = () => ({ year: new Date().getFullYear(), month: new Date().getMonth() });

/* ===== Публичное состояние режима ===== */

/** Включён ли режим разметки графика прямо на сетке месяца. */
export function isShiftMode() {
  return mode;
}

/** Активная кисть: 'work' | 'day' | 'night' | 'off' | 'eraser'. */
export function getShiftTool() {
  return tool;
}

/**
 * Ставит (или снимает) выбранную смену на дату. Возвращает итоговую смену.
 * Используется сеткой календаря в режиме «График».
 */
export function applyToolToDate(dateKey) {
  if (!mode) return null;

  const shiftId = tool === 'eraser' ? null : tool;
  setShift(dateKey, shiftId);
  triggerHaptic('light');
  return shiftId;
}

/** Включает/выключает режим разметки и приводит панель-кисть в соответствие. */
export function setShiftMode(next) {
  mode = Boolean(next);
  paintMode();
  return mode;
}

/** Настройки автозаполнения, выбранные в мини-панели «Цикл…». */
export function getShiftCycleSettings() {
  const preset = SHIFT_CYCLE_PRESETS.find((item) => item.id === cyclePresetId) ?? SHIFT_CYCLE_PRESETS[0];
  const startValue = refs?.cycleStart?.value;
  const numericDays = Math.round(Number(refs?.cycleDays?.value));
  const startDateKey = /^\d{4}-\d{2}-\d{2}$/.test(String(startValue ?? ''))
    ? String(startValue)
    : (getState().selectedDate || todayISO());

  return {
    presetId: preset.id,
    label: preset.label,
    pattern: [...preset.pattern],
    startDateKey,
    daysCount: Number.isFinite(numericDays) && numericDays > 0 ? numericDays : DEFAULT_SHIFT_CYCLE_DAYS,
    overwrite,
  };
}

/* ===== Инициализация панели ===== */

/**
 * Подключает кнопку «График» и панель-кисть.
 * @param {{ getVisibleMonth?: () => ({ year: number, month: number }) }} options
 *   getVisibleMonth — какой месяц сейчас открыт в сетке (для «Очистить месяц»).
 */
export function initShiftTools({ getVisibleMonth: visibleMonthGetter } = {}) {
  refs = {
    modeButton: document.querySelector('#calendar-shift-mode-btn'),
    panel: document.querySelector('#shift-brush'),
    hint: document.querySelector('#shift-brush-hint'),
    tools: Array.from(document.querySelectorAll('[data-shift-tool]')),
    cycleToggle: document.querySelector('#shift-cycle-toggle'),
    cyclePanel: document.querySelector('#shift-cycle-panel'),
    presets: Array.from(document.querySelectorAll('[data-shift-preset]')),
    cycleStart: document.querySelector('#shift-cycle-start'),
    cycleDays: document.querySelector('#shift-cycle-days'),
    cycleApply: document.querySelector('#shift-cycle-apply'),
    cycleClear: document.querySelector('#shift-clear-month'),
    cycleOverwrite: document.querySelector('#shift-cycle-overwrite'),
  };

  if (typeof visibleMonthGetter === 'function') getVisibleMonth = visibleMonthGetter;

  refs.modeButton?.addEventListener('click', () => {
    triggerHaptic('light');
    setShiftMode(!mode);
  });

  refs.tools.forEach((button) => {
    button.addEventListener('click', () => {
      const next = button.dataset.shiftTool;
      if (!SHIFT_TOOLS.includes(next)) return;
      tool = next;
      triggerHaptic('light');
      paintTools();
      paintHint();
    });
  });

  refs.cycleToggle?.addEventListener('click', () => {
    toggleCyclePanel(refs.cyclePanel?.hidden !== false);
  });

  refs.presets.forEach((button) => {
    button.addEventListener('click', () => {
      const preset = SHIFT_CYCLE_PRESETS.find((item) => item.id === button.dataset.shiftPreset);
      if (!preset) return;
      cyclePresetId = preset.id;
      triggerHaptic('light');
      paintPresets();
    });
  });

  refs.cycleOverwrite?.addEventListener('click', () => {
    overwrite = !overwrite;
    triggerHaptic('light');
    paintOverwrite();
  });

  refs.cycleStart?.addEventListener('input', () => {
    refs.cycleStart.dataset.dirty = 'true';
  });

  refs.cycleApply?.addEventListener('click', () => {
    const settings = getShiftCycleSettings();
    applyShiftCycle(settings);
    triggerHaptic('medium');
    paintHint(`Цикл ${settings.label} разложен на ${settings.daysCount} дн. с ${formatHumanDate(settings.startDateKey)}`);
  });

  refs.cycleClear?.addEventListener('click', () => {
    const { year, month } = getVisibleMonth();
    const prefix = monthPrefix(year, month);
    const count = Object.keys(getState().shifts).filter((key) => key.startsWith(prefix)).length;

    if (!count) {
      paintHint('В этом месяце графика пока нет');
      return;
    }

    clearMonthShifts(year, month);
    triggerHaptic('medium');
    paintHint(`Разметка месяца очищена: ${count} ${pluralize(count, ['день', 'дня', 'дней'])}`);
  });

  paint();
  return { dispose() {} };
}

/* ===== Отрисовка состояния панели ===== */

function paint() {
  syncCycleStart();
  paintMode();
  paintTools();
  paintPresets();
  paintOverwrite();
}

/** Кнопка «График» и видимость панели-кисти. */
function paintMode() {
  if (refs?.modeButton) {
    refs.modeButton.classList.toggle('is-active', mode);
    refs.modeButton.setAttribute('aria-pressed', String(mode));
    refs.modeButton.title = mode
      ? 'Выключить режим разметки графика'
      : 'Разметить смены прямо на сетке месяца';
  }

  if (refs?.panel) {
    refs.panel.hidden = !mode;
    refs.panel.classList.toggle('is-active', mode);
  }

  // Сетка знает о режиме: CSS показывает «кистевидный» курсор на ячейках
  const view = document.querySelector('#view-calendar');
  if (view) view.classList.toggle('is-shift-mode', mode);

  if (!mode && refs?.cyclePanel) toggleCyclePanel(false);
  paintHint();
}

/** Активная кисть: подсветка кнопки и цвет её акцента. */
function paintTools() {
  const shift = SHIFT_TYPES[tool];
  refs?.tools.forEach((button) => {
    const active = button.dataset.shiftTool === tool;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-pressed', String(active));
  });

  if (refs?.panel && shift) {
    refs.panel.style.setProperty('--shift-accent', shift.accent);
    refs.panel.style.setProperty('--shift-bg', shift.bg);
  }
}

/** Пресеты циклов: подсветка выбранного. */
function paintPresets() {
  refs?.presets.forEach((button) => {
    const active = button.dataset.shiftPreset === cyclePresetId;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-pressed', String(active));
  });
}

/** Кнопка «Перезаписать»: true — уже отмеченные дни тоже перезаписываются. */
function paintOverwrite() {
  if (!refs?.cycleOverwrite) return;
  refs.cycleOverwrite.classList.toggle('is-active', overwrite);
  refs.cycleOverwrite.setAttribute('aria-pressed', String(overwrite));
  refs.cycleOverwrite.title = overwrite
    ? 'Уже отмеченные дни будут перезаписаны'
    : 'Уже отмеченные дни останутся как есть';
}

/** Подсказка под заголовком панели. */
function paintHint(message = '') {
  if (!refs?.hint) return;

  if (message) {
    refs.hint.textContent = message;
    return;
  }

  const label = TOOL_LABELS[tool] ?? TOOL_LABELS.work;
  refs.hint.textContent = mode
    ? `Тапните по дню — поставится «${label}». Повторный тап снимает отметку.`
    : 'Тапните по дню — выбранная смена поставится сразу';
}

/** Дата старта цикла по умолчанию — выбранный день календаря. */
function syncCycleStart() {
  if (!refs?.cycleStart) return;

  if (!refs.cycleStart.dataset.dirty || !refs.cycleStart.value) {
    const selected = getState().selectedDate;
    refs.cycleStart.value = /^\d{4}-\d{2}-\d{2}$/.test(String(selected ?? '')) ? selected : todayISO();
  }
}

function toggleCyclePanel(open) {
  if (!refs?.cyclePanel) return;
  refs.cyclePanel.hidden = !open;
  refs.cycleToggle?.classList.toggle('is-active', open);
  refs.cycleToggle?.setAttribute('aria-pressed', String(open));
  if (open) syncCycleStart();
}

/* ===== Вспомогательные функции ===== */

function monthPrefix(year, month) {
  return `${String(year).padStart(4, '0')}-${String(month + 1).padStart(2, '0')}-`;
}

function formatHumanDate(dateKey) {
  const date = parseISODate(dateKey);
  const day = String(date.getDate()).padStart(2, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  return `${day}.${month}.${date.getFullYear()}`;
}

function pluralize(count, forms) {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return forms[0];
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return forms[1];
  return forms[2];
}
