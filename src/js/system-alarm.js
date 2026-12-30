/**
 * system-alarm.js — изолированный мост к системному приложению «Часы» Android.
 *
 * Внутри APK работает локальный Capacitor-плагин SystemAlarm (AlarmClock API).
 *
 * Важно: `@capacitor/core` грузится динамически, и ГЛАВНОЕ — сначала дожидаемся
 * импорта, и только потом проверяем `Capacitor.isNativePlatform()`. Раньше стояла
 * синхронная проверка `window.Capacitor` до загрузки ядра: она могла вернуть
 * «не поддерживается», и вызов плагина вообще не происходил.
 *
 * В браузере и Node-тестах функции не падают, а возвращают
 * `{ ok: false, reason: '…' }` с точным текстом причины.
 */

const PLUGIN_NAME = 'SystemAlarm';
const MAX_TIMER_SECONDS = 86400;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const WEB_REASON = 'Определено как веб-браузер, не нативный Android';
/** Экспорт для UI: по этому тексту отличаем «мы в браузере» от реальной ошибки. */
export const SYSTEM_ALARM_WEB_REASON = WEB_REASON;

let nativePromise = null;

function getWindowCapacitor() {
  if (typeof window === 'undefined') return null;
  const api = window.Capacitor;
  return api && typeof api === 'object' ? api : null;
}

/**
 * Синхронная подсказка для интерфейса (стили кнопок, тексты).
 * НЕ используется как «разрешение» на вызов — вызовы всегда идут через loadNative().
 */
export function isSystemAlarmSupported() {
  const api = getWindowCapacitor();

  try {
    if (api && typeof api.isNativePlatform === 'function') {
      if (!api.isNativePlatform()) return false;
      return typeof api.getPlatform !== 'function' || api.getPlatform() === 'android';
    }
  } catch (error) {
    return false;
  }

  // native-bridge Capacitor может быть доступен до загрузки @capacitor/core
  return typeof window !== 'undefined' && Boolean(window.androidBridge);
}

/** Ждём загрузку ядра и только затем решаем, нативный ли это Android. */
async function loadNative() {
  if (!nativePromise) {
    nativePromise = import('@capacitor/core')
      .then((core) => ({ core }))
      .catch((error) => ({
        error: `Не удалось загрузить @capacitor/core: ${error?.message || String(error)}`,
      }));
  }

  const loaded = await nativePromise;
  if (loaded.error) return { error: loaded.error };

  const { Capacitor, registerPlugin } = loaded.core ?? {};

  if (!Capacitor || typeof Capacitor.isNativePlatform !== 'function') {
    return { error: 'Capacitor недоступен в этой сборке' };
  }

  let native = false;
  try {
    native = Boolean(Capacitor.isNativePlatform());
  } catch (error) {
    return { error: error?.message || String(error) };
  }

  if (!native) return { error: WEB_REASON };

  if (typeof Capacitor.getPlatform === 'function' && Capacitor.getPlatform() !== 'android') {
    return { error: `Платформа ${Capacitor.getPlatform()}, поддерживается только Android` };
  }

  if (typeof registerPlugin !== 'function') {
    return { error: 'registerPlugin недоступен в @capacitor/core' };
  }

  return { plugin: registerPlugin(PLUGIN_NAME) };
}

function errorReason(error) {
  if (!error) return 'неизвестная ошибка';
  return error.message || String(error);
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

/** Диагностика: подтверждает, что Java-плагин реально зарегистрирован. */
export async function pingSystemAlarm() {
  const native = await loadNative();
  if (native.error) return { ok: false, reason: native.error };

  try {
    const result = await native.plugin.ping();
    const sdk = result?.sdk ?? null;
    return { ok: true, reason: `Плагин SystemAlarm доступен (SDK ${sdk ?? '?'})`, sdk };
  } catch (error) {
    return { ok: false, reason: errorReason(error) };
  }
}

/**
 * Ставит будильник в системных «Часах».
 * @returns {Promise<{ ok: boolean, reason: string }>}
 */
export async function setSystemAlarm({ time, label = '', days = [], skipUi = false } = {}) {
  const parsed = parseAlarmTime(time);
  if (!parsed) {
    return { ok: false, reason: `Некорректное время будильника: «${time ?? ''}»` };
  }

  const native = await loadNative();
  if (native.error) return { ok: false, reason: native.error };

  try {
    const result = await native.plugin.setAlarm({
      hour: parsed.hour,
      minutes: parsed.minute,
      message: normalizeLabel(label, 'Будильник Aero'),
      days: toCalendarWeekdays(days),
      vibrate: true,
      skipUi: skipUi === true,
    });

    if (result && result.ok === false) return { ok: false, reason: 'Плагин SystemAlarm вернул ok: false' };
    return { ok: true, reason: 'native' };
  } catch (error) {
    return { ok: false, reason: errorReason(error) };
  }
}

/**
 * Запускает таймер в системных «Часах».
 * @returns {Promise<{ ok: boolean, reason: string }>}
 */
export async function setSystemTimer({ seconds, label = '', skipUi = false } = {}) {
  const total = Math.round(Number(seconds));
  if (!Number.isFinite(total) || total < 1 || total > MAX_TIMER_SECONDS) {
    return { ok: false, reason: `Некорректная длительность таймера: ${seconds} сек` };
  }

  const native = await loadNative();
  if (native.error) return { ok: false, reason: native.error };

  try {
    const result = await native.plugin.setTimer({
      seconds: total,
      message: normalizeLabel(label, 'Таймер Aero'),
      skipUi: skipUi === true,
    });

    if (result && result.ok === false) return { ok: false, reason: 'Плагин SystemAlarm вернул ok: false' };
    return { ok: true, reason: 'native' };
  } catch (error) {
    return { ok: false, reason: errorReason(error) };
  }
}

/** Открывает системный список будильников. */
export async function openSystemAlarms() {
  const native = await loadNative();
  if (native.error) return { ok: false, reason: native.error };

  try {
    await native.plugin.showAlarms();
    return { ok: true, reason: 'native' };
  } catch (error) {
    return { ok: false, reason: errorReason(error) };
  }
}

/** Открывает системный список таймеров (плагин сам откатится к будильникам). */
export async function openSystemTimers() {
  const native = await loadNative();
  if (native.error) return { ok: false, reason: native.error };

  try {
    await native.plugin.showTimers();
    return { ok: true, reason: 'native' };
  } catch (error) {
    return { ok: false, reason: errorReason(error) };
  }
}
