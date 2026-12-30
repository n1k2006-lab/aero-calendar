/**
 * system-alarm.js — изолированный мост к системному приложению «Часы» Android.
 *
 * Внутри APK работает локальный Capacitor-плагин SystemAlarm (AlarmClock API):
 * будильники и таймеры ставит сама система, поэтому звонок не зависит от WebView.
 *
 * Важно: `@capacitor/core` подгружается лениво через динамический import(),
 * чтобы Node-тесты (`npm run test:ai`, `npm run test:voice`) и браузерная
 * сборка не тянули нативное окружение. В вебе все функции возвращают
 * `{ ok: false, reason: 'web' }` и никогда не бросают исключений.
 */

const PLUGIN_NAME = 'SystemAlarm';
const MAX_TIMER_SECONDS = 86400;
const WEB_UNSUPPORTED = { ok: false, reason: 'web' };
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

let pluginPromise = null;

/** window.Capacitor без обращения к нативным модулям (в Node window нет). */
function getCapacitorApi() {
  if (typeof window === 'undefined') return null;
  const api = window.Capacitor;
  return api && typeof api === 'object' ? api : null;
}

/** true только в нативной сборке Capacitor на Android. */
export function isSystemAlarmSupported() {
  const api = getCapacitorApi();
  if (!api || typeof api.isNativePlatform !== 'function') return false;

  try {
    if (!api.isNativePlatform()) return false;
    if (typeof api.getPlatform === 'function') return api.getPlatform() === 'android';
    return true;
  } catch (error) {
    return false;
  }
}

/** Ленивая загрузка плагина: в браузере и тестах не выполняется вовсе. */
async function getSystemAlarmPlugin() {
  if (!isSystemAlarmSupported()) return null;

  if (!pluginPromise) {
    pluginPromise = import('@capacitor/core')
      .then((core) => core.registerPlugin(PLUGIN_NAME))
      .catch((error) => {
        console.warn('[system-alarm] Не удалось загрузить плагин SystemAlarm:', error);
        return null;
      });
  }

  return pluginPromise;
}

/** «HH:MM» → { hour, minute } или null. */
function parseAlarmTime(value) {
  const match = TIME_RE.exec(String(value ?? '').trim());
  if (!match) return null;
  return { hour: Number(match[1]), minute: Number(match[2]) };
}

function normalizeLabel(label, fallback) {
  const text = String(label ?? '').trim().replace(/\s+/g, ' ');
  return (text || fallback).slice(0, 120);
}

/**
 * Дни недели из state.js (1 = Пн … 7 = Вс) в формат java.util.Calendar
 * (1 = Вс, 2 = Пн … 7 = Сб), который ждёт EXTRA_DAYS.
 */
export function toCalendarWeekdays(days) {
  if (!Array.isArray(days)) return [];

  const result = [];
  days.forEach((value) => {
    const day = Number(value);
    if (!Number.isInteger(day) || day < 1 || day > 7) return;
    const calendarDay = day === 7 ? 1 : day + 1;
    if (!result.includes(calendarDay)) result.push(calendarDay);
  });

  return result.sort((first, second) => first - second);
}

/**
 * Ставит будильник в системных «Часах».
 * @returns {Promise<{ ok: boolean, reason: 'native'|'web'|'invalid-time'|'plugin'|'error', message?: string }>}
 */
export async function setSystemAlarm({ time, label = '', days = [], skipUi = true } = {}) {
  if (!isSystemAlarmSupported()) return { ...WEB_UNSUPPORTED };

  const parsed = parseAlarmTime(time);
  if (!parsed) return { ok: false, reason: 'invalid-time' };

  const plugin = await getSystemAlarmPlugin();
  if (!plugin) return { ok: false, reason: 'plugin' };

  try {
    const result = await plugin.setAlarm({
      hour: parsed.hour,
      minutes: parsed.minute,
      message: normalizeLabel(label, 'Будильник Aero'),
      days: toCalendarWeekdays(days),
      vibrate: true,
      skipUi: skipUi !== false,
    });

    if (result && result.ok === false) return { ok: false, reason: 'error' };
    return { ok: true, reason: 'native' };
  } catch (error) {
    console.warn('[system-alarm] setAlarm не сработал:', error);
    return { ok: false, reason: 'error', message: String(error?.message ?? '') };
  }
}

/**
 * Запускает таймер в системных «Часах».
 * @returns {Promise<{ ok: boolean, reason: 'native'|'web'|'invalid'|'plugin'|'error', message?: string }>}
 */
export async function setSystemTimer({ seconds, label = '', skipUi = true } = {}) {
  if (!isSystemAlarmSupported()) return { ...WEB_UNSUPPORTED };

  const total = Math.round(Number(seconds));
  if (!Number.isFinite(total) || total < 1 || total > MAX_TIMER_SECONDS) {
    return { ok: false, reason: 'invalid' };
  }

  const plugin = await getSystemAlarmPlugin();
  if (!plugin) return { ok: false, reason: 'plugin' };

  try {
    const result = await plugin.setTimer({
      seconds: total,
      message: normalizeLabel(label, 'Таймер Aero'),
      skipUi: skipUi !== false,
    });

    if (result && result.ok === false) return { ok: false, reason: 'error' };
    return { ok: true, reason: 'native' };
  } catch (error) {
    console.warn('[system-alarm] setTimer не сработал:', error);
    return { ok: false, reason: 'error', message: String(error?.message ?? '') };
  }
}

/** Открывает системный список будильников. */
export async function openSystemAlarms() {
  if (!isSystemAlarmSupported()) return { ...WEB_UNSUPPORTED };

  const plugin = await getSystemAlarmPlugin();
  if (!plugin) return { ok: false, reason: 'plugin' };

  try {
    await plugin.showAlarms();
    return { ok: true, reason: 'native' };
  } catch (error) {
    console.warn('[system-alarm] showAlarms не сработал:', error);
    return { ok: false, reason: 'error', message: String(error?.message ?? '') };
  }
}

/** Открывает системный список таймеров (плагин сам откатится к будильникам). */
export async function openSystemTimers() {
  if (!isSystemAlarmSupported()) return { ...WEB_UNSUPPORTED };

  const plugin = await getSystemAlarmPlugin();
  if (!plugin) return { ok: false, reason: 'plugin' };

  try {
    await plugin.showTimers();
    return { ok: true, reason: 'native' };
  } catch (error) {
    console.warn('[system-alarm] showTimers не сработал:', error);
    return { ok: false, reason: 'error', message: String(error?.message ?? '') };
  }
}
