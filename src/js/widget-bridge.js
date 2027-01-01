/**
 * widget-bridge.js — мост между Aero Calendar и нативным Android-виджетом.
 *
 *  - buildWidgetSnapshot() — компактный JSON для RemoteViews: дата, числовой
 *    WMO-код погоды, признак дня/ночи, короткий город и ближайшие задачи
 *    на сегодня и следующие 3 дня;
 *  - syncWidgetSnapshot() — отправляет снимок в плагин AeroWidget с простой
 *    дедупликацией по содержимому (без updatedAt), чтобы не дёргать мост зря;
 *  - initWidgetBridge() — подписки на state.js и погоду, слушатель кликов
 *    по виджету и обработка отложенного действия при холодном запуске.
 *
 * Модуль полностью безопасен в браузере и в Node-тестах без Capacitor:
 * при отсутствии нативного плагина вызовы просто ничего не делают.
 */

import {
  EVENT_CATEGORIES,
  SHIFT_TYPES,
  WIDGET_STYLES,
  computeUpcomingShifts,
  formatISODate,
  getState,
  getUpcomingWeekShifts,
  isWorkingShift,
  subscribe,
} from './state.js';
import { describeWeather, getWeather } from './weather.js';

const WEATHER_CACHE_KEY = 'aero_weather_cache_v1';
const SYNC_DEBOUNCE_MS = 250;
const TASK_LIMIT = 12;
const TASK_DAYS_AHEAD = 3;
/** Сколько задач на сегодня влезает в виджет (строки 1–3) и сколько дней в полоске. */
const TODAY_TASK_ROWS = 3;
const WEEK_DAYS = 7;
/** Насколько вперёд ищем ближайшую рабочую смену для подсказки. */
const NEXT_SHIFT_SCAN_DAYS = 14;
/** Цвет точки задачи, если категория неизвестна: голубой «Работа». */
const DEFAULT_TASK_COLOR = '#38bdf8';
/** Короткие дни недели для подсказки «След. смена: пн 4 (Р)». */
const WEEKDAY_SHORT_LOWER = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
const WIDGET_ACTIONS = ['voice', 'calendar'];
/**
 * Изменения сменного графика должны доезжать до рабочего стола без дебаунса:
 * плитки недели перерисовываются мгновенно, даже если пользователь тапает
 * по дням подряд.
 */
const SHIFT_META_TYPES = ['shift-set', 'shift-cycle', 'shifts-clear'];
/** Окно дедупликации кликов виджета: тёплый notify и pending не срабатывают дважды. */
const ACTION_DEDUPE_MS = 1500;

/** Эмодзи погоды по кодам WMO (Open-Meteo). */
const EMOJI_RANGES = [
  { from: 0, to: 0, emoji: '☀️', night: '🌙' },
  { from: 1, to: 2, emoji: '🌤️', night: '🌙' },
  { from: 3, to: 3, emoji: '☁️', night: '☁️' },
  { from: 45, to: 48, emoji: '🌫️', night: '🌫️' },
  { from: 51, to: 57, emoji: '🌦️', night: '🌦️' },
  { from: 61, to: 67, emoji: '🌧️', night: '🌧️' },
  { from: 71, to: 77, emoji: '❄️', night: '❄️' },
  { from: 80, to: 82, emoji: '🌧️', night: '🌧️' },
  { from: 85, to: 86, emoji: '🌨️', night: '🌨️' },
  { from: 95, to: 99, emoji: '⛈️', night: '⛈️' },
];

let lastSignature = '';
let initialised = false;
let syncTimer = 0;
let lastAction = '';
let lastActionAt = 0;
let lastWidgetStyle = '';

/* ===== Чистые функции снимка ===== */

/** Температура для виджета: -2.6 → «-3°», 14.2 → «14°», пусто → «--°». */
export function formatWidgetTemp(value) {
  if (value === null || value === undefined || value === '') return '--°';

  const number = Number(value);
  if (!Number.isFinite(number)) return '--°';

  return `${Math.round(number)}°`;
}

/** Эмодзи погоды по коду WMO с учётом дня и ночи. */
export function widgetWeatherEmoji(code, isDay = true) {
  const numeric = Number(code);
  if (!Number.isFinite(numeric)) return '';

  for (const range of EMOJI_RANGES) {
    if (numeric >= range.from && numeric <= range.to) {
      return isDay === false ? range.night : range.emoji;
    }
  }

  return '🌡️';
}

/**
 * Короткое название города для виджета: «Гомель, Gomelskaya Oblast» → «Гомель».
 * Регион и страну после первой запятой отбрасываем, чтобы строка поместилась.
 */
export function shortenWidgetCity(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';

  const comma = raw.indexOf(',');
  if (comma <= 0) return raw;

  const head = raw.slice(0, comma).trim();
  return head || raw;
}

/**
 * День или ночь: сначала верим погодным данным (isDay / is_day),
 * а если поля нет — считаем по часам (06:00–20:59 — день).
 */
export function widgetIsDay(weatherData = null, now = new Date()) {
  const current = weatherData?.current ?? weatherData ?? null;

  if (current && typeof current.isDay === 'boolean') return current.isDay;

  const rawFlag = current?.isDay ?? current?.is_day;
  if (rawFlag !== undefined && rawFlag !== null && rawFlag !== '') {
    return Number(rawFlag) !== 0;
  }

  const hours = now instanceof Date && !Number.isNaN(now.getTime()) ? now.getHours() : new Date().getHours();
  return hours >= 6 && hours < 21;
}

/**
 * Собирает JSON-снимок для нативного виджета.
 * @param {object} state — состояние из state.js
 * @param {object|null} weatherData — данные Open-Meteo (current/daily/city)
 * @param {Date} now — текущий момент
 */
export function buildWidgetSnapshot(state = getState(), weatherData = null, now = new Date()) {
  const current = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();
  const todayIso = formatISODate(current);
  const lastIso = formatISODate(addDays(current, TASK_DAYS_AHEAD));

  const events = Array.isArray(state?.events) ? state.events : [];
  const tasks = events
    .filter((event) => event
      && !event.completed
      && String(event.title ?? '').trim()
      && String(event.date ?? '') >= todayIso
      && String(event.date ?? '') <= lastIso)
    .map((event) => ({
      date: String(event.date),
      time: String(event.time ?? ''),
      title: String(event.title).trim(),
      category: event.type === 'reminder' ? 'reminder' : 'event',
      // Цветная точка и признак выполнения для компактных строк виджета
      categoryColor: resolveTaskColor(event),
      done: Boolean(event.completed),
    }))
    .sort(compareTasks)
    .slice(0, TASK_LIMIT);

  // Если на сегодня событий нет — показываем ближайший включённый будильник
  if (!tasks.some((task) => task.date === todayIso)) {
    const alarm = nextAlarmForToday(state?.alarms, current);
    if (alarm) {
      tasks.unshift({
        date: todayIso,
        time: alarm.time,
        title: alarm.label,
        category: 'alarm',
        categoryColor: DEFAULT_TASK_COLOR,
        done: false,
      });
      if (tasks.length > TASK_LIMIT) tasks.length = TASK_LIMIT;
    }
  }

  // ===== Блок «Задачи на сегодня»: до трёх строк + счётчик скрытых =====
  const todayRows = collectTodayTasks(events, todayIso, current);
  const todayTasks = todayRows.slice(0, TODAY_TASK_ROWS).map((task) => ({
    time: task.time,
    title: task.title,
    categoryColor: task.categoryColor,
    done: task.done,
  }));
  const todayTotalCount = todayRows.length;
  const moreEventsCount = Math.max(0, todayTotalCount - todayTasks.length);
  // Ближайшая рабочая смена: подсказка, если в полоске из 7 дней смен нет
  const nextWorkShiftText = nextWorkShiftLabel(state?.shifts, current);

  const weather = weatherData ?? readWeatherCache() ?? safeWeather();
  const data = weather?.current ?? null;
  const code = Number(data?.code);
  const hasCode = Boolean(data) && Number.isFinite(code);
  const isDay = widgetIsDay(weather, current);

  // Скользящие 7 дней «сегодня + 6»: прошедших дней в полоске нет, поэтому на
  // рабочем столе всегда видны ближайшие смены. Первая плитка — сегодня.
  const week = upcomingWeekFor(state, current);
  const todayShift = week[0]?.shiftId ?? null;

  return {
    updatedAt: current.getTime(),
    todayIso,
    tempText: formatWidgetTemp(data?.temp),
    weatherCode: hasCode ? Math.round(code) : -1,
    isDay,
    weatherEmoji: data ? widgetWeatherEmoji(code, isDay) : '',
    weatherDesc: hasCode ? describeWeather(code) : '',
    city: shortenWidgetCity(resolveCity(weather, state)),
    season: String(state?.seasonMode ?? 'auto'),
    // Стиль прозрачности виджета: glass | solid | floating (Часть 3)
    widgetStyle: resolveWidgetStyle(state),
    // Сегодняшняя смена словами: «Рабочий» / «День» / «Ночь» / «Выходной» / ''
    todayShiftLabel: todayShift ? (SHIFT_TYPES[todayShift]?.label ?? '') : '',
    // Полоска «Сегодня + 6 дней»: { weekday, day, shift, isWorking, isToday }
    weekDays: week.map((day) => ({
      weekday: day.weekdayShort,
      day: String(day.dayNumber),
      shift: day.shiftShort,
      isWorking: day.isWorking,
      isToday: day.isToday,
    })),
    // Блок задач на сегодня: до трёх строк { time, title, categoryColor, done }
    todayTasks,
    todayTotalCount,
    moreEventsCount,
    // «След. смена: пн 4 (Р)» — подсказка, если ближайшая смена дальше 6 дней
    nextWorkShiftText,
    tasks,
  };
}

/**
 * Скользящая полоска для виджета: живое состояние берём через публичный
 * getUpcomingWeekShifts(), подготовленный объект (тесты) — через ту же чистую
 * логику computeUpcomingShifts(). Оба пути дают «сегодня + 6 дней».
 */
function upcomingWeekFor(state, current) {
  if (!state || state === getState()) return getUpcomingWeekShifts(current, WEEK_DAYS);

  return computeUpcomingShifts(state.shifts, current, WEEK_DAYS);
}

/** Цвет точки категории события для виджета (дефолт — голубой «Работа»). */
export function resolveTaskColor(event) {
  const category = EVENT_CATEGORIES[event?.category];
  return category?.color ?? DEFAULT_TASK_COLOR;
}

/**
 * Задачи на сегодня для виджета: сначала невыполненные и актуальные по времени,
 * ниже — прошедшие и выполненные. Сортировка внутри групп по времени.
 * @returns {Array<{ time: string, title: string, categoryColor: string, done: boolean, past: boolean }>}
 */
export function collectTodayTasks(events, todayIso, now = new Date()) {
  const list = Array.isArray(events) ? events : [];
  const nowMinutes = now.getHours() * 60 + now.getMinutes();

  const rows = list
    .filter((event) => event
      && String(event.date ?? '') === todayIso
      && String(event.title ?? '').trim())
    .map((event) => {
      const time = typeof event.time === 'string' ? event.time : '';
      const minutes = time ? toMinutes(time) : Number.POSITIVE_INFINITY;
      const done = Boolean(event.completed);
      const past = !done && Number.isFinite(minutes) && minutes < nowMinutes;

      return {
        time,
        title: String(event.title).trim(),
        categoryColor: resolveTaskColor(event),
        done,
        past,
        minutes,
      };
    });

  rows.sort((left, right) => {
    // 0 — актуальные, 1 — прошедшие невыполненные, 2 — уже выполненные
    const leftRank = left.done ? 2 : (left.past ? 1 : 0);
    const rightRank = right.done ? 2 : (right.past ? 1 : 0);
    if (leftRank !== rightRank) return leftRank - rightRank;
    if (left.minutes !== right.minutes) return left.minutes < right.minutes ? -1 : 1;
    return left.title.localeCompare(right.title, 'ru');
  });

  return rows;
}

/**
 * Ближайшая рабочая смена в 14 днях начиная с завтрашнего: «След. смена: пн 4 (Р)».
 * Пустая строка — рабочих смен впереди нет.
 */
export function nextWorkShiftLabel(shifts, now = new Date()) {
  const source = shifts && typeof shifts === 'object' ? shifts : {};

  for (let offset = 1; offset <= NEXT_SHIFT_SCAN_DAYS; offset += 1) {
    const date = addDays(now, offset);
    const dateKey = formatISODate(date);
    const shiftId = source[dateKey];
    if (!isWorkingShift(shiftId)) continue;

    const weekday = WEEKDAY_SHORT_LOWER[date.getDay()];
    const shift = SHIFT_TYPES[shiftId];
    return `След. смена: ${weekday} ${date.getDate()} (${shift.short})`;
  }

  return '';
}

/** Стиль виджета из состояния: неизвестное значение → «лёгкое стекло». */
export function resolveWidgetStyle(state = getState()) {
  const style = state?.widgetStyle;
  return WIDGET_STYLES.includes(style) ? style : 'glass';
}

/* ===== Синхронизация с нативным плагином ===== */

/**
 * Отправляет снимок в AeroWidget.updateSnapshot() с дедупликацией.
 * @param {{ weather?: object|null, force?: boolean }} options
 *   force — игнорировать дедупликацию (смена стиля виджета должна применяться сразу)
 * @returns {Promise<{ ok: boolean, skipped: boolean, reason?: string }>}
 */
export async function syncWidgetSnapshot({ weather, force = false } = {}) {
  const plugin = getWidgetPlugin();
  const snapshot = buildWidgetSnapshot(getState(), weather ?? null, new Date());
  const signature = JSON.stringify({ ...snapshot, updatedAt: 0 });

  if (!force && signature === lastSignature) {
    return { ok: true, skipped: true, reason: 'unchanged' };
  }

  if (!plugin) {
    return { ok: false, skipped: true, reason: 'no-native' };
  }

  try {
    await plugin.updateSnapshot({ snapshot: JSON.stringify(snapshot) });
    lastSignature = signature;
    return { ok: true, skipped: false };
  } catch (error) {
    console.warn('[widget-bridge] Не удалось обновить виджет:', error);
    return { ok: false, skipped: false, reason: 'error' };
  }
}

/** Сбрасывает запомненную подпись (например, после смены города). */
export function resetWidgetSignature() {
  lastSignature = '';
}

/* ===== Инициализация моста ===== */

/**
 * Подключает виджет к приложению.
 * @param {{ onAction?: (action: 'voice'|'calendar') => void }} options
 */
export function initWidgetBridge({ onAction } = {}) {
  if (initialised) return { dispose() {} };
  initialised = true;

  const handler = typeof onAction === 'function' ? onAction : () => {};

  lastWidgetStyle = resolveWidgetStyle(getState());

  subscribe((state, meta) => {
    // Любая разметка смены — мгновенный force-снимок: плитки недели на
    // рабочем столе обновляются сразу после тапа по дню.
    if (SHIFT_META_TYPES.includes(meta?.type)) {
      void syncWidgetSnapshot({ force: true });
      return;
    }

    scheduleSync();
  });

  // Смена стиля прозрачности должна доехать до рабочего стола мгновенно:
  // JSON снимка уже изменился, поэтому идём мимо дебаунса и дедупликации.
  subscribe(() => {
    const style = resolveWidgetStyle(getState());
    if (style === lastWidgetStyle) return;

    lastWidgetStyle = style;
    void syncWidgetSnapshot({ force: true });
  });

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('aero:weather-updated', (event) => {
      void syncWidgetSnapshot({ weather: event?.detail ?? null });
    });
  }

  const plugin = getWidgetPlugin();

  /** Одно действие не должно сработать дважды (тёплый клик + отложенное). */
  const handleAction = (action) => {
    if (!WIDGET_ACTIONS.includes(action)) return;

    const now = Date.now();
    if (action === lastAction && now - lastActionAt < ACTION_DEDUPE_MS) return;

    lastAction = action;
    lastActionAt = now;
    handler(action);
  };

  if (plugin?.addListener) {
    try {
      const listener = plugin.addListener('widgetAction', (data) => {
        const action = typeof data?.action === 'string' ? data.action : '';
        handleAction(action);

        // Тёплый клик: снимаем отложенное действие, чтобы оно не сработало при следующем старте
        if (WIDGET_ACTIONS.includes(action) && plugin.consumePendingAction) {
          Promise.resolve()
            .then(() => plugin.consumePendingAction())
            .catch(() => {});
        }
      });

      if (listener && typeof listener.catch === 'function') {
        listener.catch((error) => console.warn('[widget-bridge] Слушатель виджета:', error));
      }
    } catch (error) {
      console.warn('[widget-bridge] Не удалось подписаться на клики виджета:', error);
    }
  }

  // Холодный запуск с кнопки микрофона: действие ждало в SharedPreferences
  if (plugin?.consumePendingAction) {
    Promise.resolve()
      .then(() => plugin.consumePendingAction())
      .then((result) => handleAction(typeof result?.action === 'string' ? result.action : ''))
      .catch((error) => console.warn('[widget-bridge] Отложенное действие:', error));
  }

  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', () => {
      // Приложение уходит в фон — фиксируем свежий снимок
      if (document.hidden) void syncWidgetSnapshot();
    });
  }

  void syncWidgetSnapshot();

  // Мост Capacitor может появиться чуть позже первого кадра — один тихий повтор
  if (typeof window !== 'undefined' && typeof window.setTimeout === 'function') {
    window.setTimeout(() => {
      void syncWidgetSnapshot();
    }, 1500);
  }

  return {
    dispose() {
      if (syncTimer && typeof window !== 'undefined') {
        window.clearTimeout(syncTimer);
        syncTimer = 0;
      }
      initialised = false;
    },
  };
}

/* ===== Вспомогательные функции ===== */

function scheduleSync() {
  if (typeof window === 'undefined' || typeof window.setTimeout !== 'function') return;

  window.clearTimeout(syncTimer);
  syncTimer = window.setTimeout(() => {
    syncTimer = 0;
    void syncWidgetSnapshot();
  }, SYNC_DEBOUNCE_MS);
}

function addDays(date, days) {
  const result = new Date(date.getTime());
  result.setDate(result.getDate() + days);
  return result;
}

function compareTasks(left, right) {
  if (left.date !== right.date) return left.date < right.date ? -1 : 1;

  const leftTime = left.time || '99:99';
  const rightTime = right.time || '99:99';
  if (leftTime === rightTime) return 0;
  return leftTime < rightTime ? -1 : 1;
}

/** Ближайший включённый будильник, который прозвучит сегодня. */
function nextAlarmForToday(alarms, now) {
  if (!Array.isArray(alarms)) return null;

  const iso = formatISODate(now);
  const weekday = ((now.getDay() + 6) % 7) + 1; // 1 = Пн … 7 = Вс
  const nowMinutes = now.getHours() * 60 + now.getMinutes();

  const candidates = alarms
    .filter((alarm) => alarm && alarm.enabled !== false && /^\d{2}:\d{2}$/.test(String(alarm.time ?? '')))
    .filter((alarm) => {
      if (alarm.date) return alarm.date === iso;
      const days = Array.isArray(alarm.days) ? alarm.days.map(Number) : [];
      return days.length === 0 || days.includes(weekday);
    })
    .map((alarm) => ({
      time: String(alarm.time),
      label: String(alarm.label ?? 'Будильник').trim() || 'Будильник',
      minutes: toMinutes(String(alarm.time)),
    }))
    .filter((alarm) => alarm.minutes >= nowMinutes)
    .sort((left, right) => left.minutes - right.minutes);

  return candidates[0] ?? null;
}

function toMinutes(time) {
  const [hours, minutes] = String(time).split(':').map(Number);
  const safeHours = Number.isFinite(hours) ? hours : 0;
  const safeMinutes = Number.isFinite(minutes) ? minutes : 0;
  return safeHours * 60 + safeMinutes;
}

function resolveCity(weather, state) {
  const fromWeather = String(weather?.city ?? '').trim();
  if (fromWeather) return fromWeather;

  const fromState = String(state?.city?.name ?? '').trim();
  if (!fromState || fromState === 'Авто') return '';
  return fromState;
}

function readWeatherCache() {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(WEATHER_CACHE_KEY);
    if (!raw) return null;

    const parsed = JSON.parse(raw);
    return parsed?.data?.current ? parsed.data : null;
  } catch (error) {
    return null;
  }
}

function safeWeather() {
  try {
    return getWeather();
  } catch (error) {
    return null;
  }
}

function getWidgetPlugin() {
  if (typeof window === 'undefined') return null;

  const capacitor = window.Capacitor;
  if (!capacitor) return null;

  try {
    if (typeof capacitor.isNativePlatform === 'function' && !capacitor.isNativePlatform()) return null;
  } catch (error) {
    return null;
  }

  const plugin = capacitor.Plugins?.AeroWidget;
  return plugin && typeof plugin.updateSnapshot === 'function' ? plugin : null;
}
