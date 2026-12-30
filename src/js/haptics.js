/**
 * haptics.js — лёгкий тактильный отклик без новых зависимостей.
 *
 * Android: нативный плагин AeroHaptics → WebView.performHapticFeedback()
 * с флагом FLAG_IGNORE_VIEW_SETTING. Разрешение VIBRATE не нужно, системные
 * настройки вибрации телефона уважаются.
 *
 * Веб: короткий navigator.vibrate(), если браузер это умеет.
 *
 * Модуль безопасен в Node-тестах: без Capacitor и navigator просто возвращает false.
 * Модуль ничего не делает на этапе импорта.
 */

import { getState } from './state.js';

export const HAPTIC_STYLES = ['light', 'medium', 'heavy'];

/** Вибрация в миллисекундах для веба: «щелчок» вместо полноценной вибрации. */
const WEB_VIBRATION_MS = { light: 5, medium: 10, heavy: 18 };

/** Пользователь выключил «Тактильный отклик» в настройках? */
function isHapticsEnabled() {
  try {
    return getState().hapticsEnabled !== false;
  } catch (error) {
    return true;
  }
}

/** Нативный плагин AeroHaptics (только внутри приложения Capacitor). */
function getNativePlugin() {
  if (typeof globalThis === 'undefined') return null;

  const capacitor = globalThis.Capacitor;
  if (!capacitor || typeof capacitor.isNativePlatform !== 'function') return null;

  let native = false;
  try {
    native = Boolean(capacitor.isNativePlatform());
  } catch (error) {
    native = false;
  }
  if (!native) return null;

  const plugin = capacitor.Plugins?.AeroHaptics;
  return plugin && typeof plugin.impact === 'function' ? plugin : null;
}

/**
 * Короткий тактильный отклик.
 * @param {'light'|'medium'|'heavy'} style
 * @returns {boolean} true, если отклик действительно отправлен
 */
export function triggerHaptic(style = 'light') {
  const normalized = HAPTIC_STYLES.includes(style) ? style : 'light';

  if (!isHapticsEnabled()) return false;

  const plugin = getNativePlugin();
  if (plugin) {
    try {
      const result = plugin.impact({ style: normalized });
      // Промис не должен всплывать как unhandled rejection
      if (result && typeof result.catch === 'function') result.catch(() => {});
      return true;
    } catch (error) {
      // Плагин может быть не зарегистрирован в старой сборке — молча идём дальше
    }
  }

  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    try {
      navigator.vibrate(WEB_VIBRATION_MS[normalized] ?? WEB_VIBRATION_MS.light);
      return true;
    } catch (error) {
      return false;
    }
  }

  return false;
}
